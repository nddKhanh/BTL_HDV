# Hệ thống thương mại điện tử bán lẻ Microservices

Nhà sách trực tuyến gồm một API Gateway và sáu microservice Quarkus Java 21 với database PostgreSQL tách biệt.
Mỗi service sở hữu dữ liệu của mình, giao tiếp đồng bộ qua REST và bất đồng bộ qua RabbitMQ.
Giao diện web co giãn theo màn hình, quản trị đăng nhập qua Keycloak, mọi request được theo dõi bằng Jaeger, Prometheus và Grafana.

## Kiến trúc

| Service | Cổng | Database | Trách nhiệm |
|---|---:|---|---|
| `web` | 3000 | không có | Giao diện cửa hàng (nginx); chuyển `/api` tới gateway và `/auth` tới Keycloak. |
| `api-gateway` | 8080 | không có | Điểm vào duy nhất: định tuyến, giới hạn tần suất, circuit breaker, `X-Request-Id`. |
| `catalog-service` | 8081 | `catalog_db` / 5433 | Danh mục, sản phẩm, giá và tồn kho. |
| `order-service` | 8082 | `order_db` / 5434 | Guest checkout và điều phối vòng đời đơn hàng. |
| `ai-rag-service` | 8083 | `knowledge_db` / 5435 | Hỏi đáp RAG từ FAQ và feed sản phẩm. |
| `payment-service` | 8084 | `payment_db` / 5436 | Thanh toán mô phỏng, idempotent theo đơn hàng. |
| `shipping-service` | 8085 | `shipping_db` / 5437 | Shipment và trạng thái giao hàng. |
| `notification-service` | 8086 | `notification_db` / 5438 | Lưu thông báo mô phỏng theo sự kiện đơn hàng. |
| `keycloak` | 8180 | dữ liệu dev trong container | Đăng nhập quản trị, cấp JWT có role `admin`. |
| `jaeger` | 16686 | bộ nhớ | Xem trace của một request qua nhiều service. |
| `prometheus`, `grafana` | 9090, 3001 | không có | Metrics và dashboard; chỉ chạy với profile `observability`. |

`catalog-service` cũng là Product Service của hệ thống.
Nó sở hữu sản phẩm, giá và tồn kho nên không có một `product-service` trùng lặp.

```mermaid
flowchart LR
    Client --> Web
    Web -->|/auth| Keycloak
    Web -->|/api| Gateway
    Gateway --> Catalog
    Gateway --> Order
    Gateway --> RAG
    Order -->|C1, C2, C4| Catalog
    Order -->|thanh toán| Payment
    Order -->|tạo shipment| Shipping
    Order -.->|outbox, sự kiện| RabbitMQ
    RabbitMQ -.-> Notification
    RAG -->|C5| Catalog
```

## Công nghệ

| Nhóm | Công nghệ |
|---|---|
| Service | Quarkus 3, Java 21, REST, Hibernate ORM Panache, Flyway, Bean Validation |
| Dữ liệu | PostgreSQL 16 cho từng service, pgvector cho tri thức AI |
| Giao tiếp | REST đồng bộ; RabbitMQ với outbox, hàng đợi lỗi (DLQ) và consumer chống trùng |
| Độ tin cậy | Circuit breaker ở gateway và ở các lời gọi từ Order; retry khi lỗi kết nối; timeout; payment, shipment và giữ kho idempotent theo đơn |
| Bảo mật | Keycloak (OIDC, JWT, PKCE) cho quản trị; `X-Internal-Key` giữa các service; `X-Checkout-Key` cho từng đơn; rate limit ở gateway |
| AI | RAG với LangChain4j, Gemini và pgvector |
| Quan sát | OpenTelemetry và Jaeger (trace, kể cả câu SQL); Micrometer, Prometheus và Grafana; log có `traceId`; health check |
| Triển khai | Docker Compose; Kubernetes (kustomize, minikube); GitHub Actions với test và e2e |
| Giao diện | HTML, CSS và JavaScript thuần, nginx; responsive cho máy tính, máy tính bảng và điện thoại |

## Vòng đời đơn hàng

1. `POST /api/orders` gửi email, địa chỉ giao hàng và các dòng hàng.
2. Order lấy báo giá C1, lưu snapshot giá, gọi C2 giữ kho và chuyển đơn sang `CONFIRMED`.
3. `POST /api/orders/{id}/pay` với `X-Checkout-Key` tạo payment idempotent.
4. Payment được ủy quyền thì Order chuyển đơn sang `PAID`, tạo shipment.
5. `POST /api/orders/{id}/cancel` hoàn kho C4.
   Nếu đã có shipment hoặc payment, Order chỉ hủy khi shipment còn `CREATED`, sau đó hoàn tiền.
6. Mỗi lần đổi trạng thái, Order ghi sự kiện vào bảng outbox cùng giao dịch; sự kiện được gửi qua RabbitMQ và Notification lưu thành thông báo.

Client chỉ gọi qua `http://localhost:8080`.
Gateway không mở đường dẫn `/internal/**`; cổng 8081–8086 chỉ mở ở `127.0.0.1` để kiểm tra.

Các service nội bộ dùng `X-Internal-Key`.
Mọi response đều trả lại `X-Request-Id`.
`X-Checkout-Key` là capability bí mật của một guest order và chỉ dùng để xem, thanh toán hoặc hủy đúng đơn đó.

## API chính

| Service | API |
|---|---|
| Catalog | Public: `GET /api/products`, `GET /api/products/{id}`, `GET /api/categories`, `GET /api/categories/{id}`; Admin (JWT có role `admin` hoặc `X-Admin-Key`): `POST/PUT/DELETE /api/admin/products`, `PATCH /api/admin/products/{id}/stock`, `POST/PUT/DELETE /api/admin/categories`; Internal (`X-Internal-Key`): C1 `POST /internal/catalog/quote`, C2/C3/C4 `/internal/stock/reservations`, C5 `GET /internal/ai/products`. |
| Order | `POST /api/orders`; `GET /api/orders/{id}`; `POST /api/orders/{id}/pay`; `POST /api/orders/{id}/cancel`. |
| Payment | `POST /internal/payments`; `GET /internal/payments/{orderId}`; `POST /internal/payments/{orderId}/refund`. |
| Shipping | `POST /internal/shipments`; `GET /internal/shipments/{orderId}`; `POST /internal/shipments/{orderId}/cancel`. |
| Notification | `POST /internal/notifications`; `GET /internal/notifications/{orderId}`. |
| AI RAG | `POST /api/chat`; `POST /api/admin/knowledge/documents`; `POST /api/admin/knowledge/reindex`. |

Payment, shipment và notification là mô phỏng có trạng thái bền vững trong database.
Chúng không gọi cổng thanh toán, hãng vận chuyển hoặc SMTP thật.

## Chạy bằng Docker Compose

### 1. Yêu cầu môi trường

- Java JDK 21 (ví dụ Eclipse Temurin 21).
- Docker Desktop (hỗ trợ `docker compose` v2).
- Apache Maven 3.9+ *(tùy chọn — có thể dùng trực tiếp Maven Wrapper trong `catalog-service` và `ai-rag-service` nếu chưa cài `mvn` toàn cục)*.

### 2. Tạo file biến môi trường `.env`

```powershell
Copy-Item .env.example .env
# Điền password database, RABBITMQ_PASSWORD, INTERNAL_API_KEY, ADMIN_API_KEY, KEYCLOAK_ADMIN_PASSWORD và GEMINI_API_KEY.
```

### 3. Biên dịch (package) đủ cả 7 module

Compose build image từ `target/quarkus-app/` của từng service, vì vậy cần package đủ 7 module trước:

```powershell
.\catalog-service\mvnw.cmd -f catalog-service\pom.xml clean package -DskipTests
.\catalog-service\mvnw.cmd -f order-service\pom.xml clean package -DskipTests
.\catalog-service\mvnw.cmd -f payment-service\pom.xml clean package -DskipTests
.\catalog-service\mvnw.cmd -f shipping-service\pom.xml clean package -DskipTests
.\catalog-service\mvnw.cmd -f notification-service\pom.xml clean package -DskipTests
.\ai-rag-service\mvnw.cmd -f ai-rag-service\pom.xml clean package -DskipTests
.\catalog-service\mvnw.cmd -f api-gateway\pom.xml clean package -DskipTests
```

Maven Wrapper có sẵn tại `catalog-service` (dùng chung cho gateway và 5 service thương mại) và `ai-rag-service`. Nếu máy đã cài Maven toàn cục, có thể thay bằng `mvn -f <service>\pom.xml clean package -DskipTests`.

### 4. Khởi chạy Docker Compose

Nếu BuildKit trên Windows gặp lỗi chứng chỉ TLS (`x509`) khi tải ảnh nền `eclipse-temurin:21-jre`, hãy kéo ảnh trước:

```powershell
docker pull eclipse-temurin:21-jre
```

Sau đó build và khởi chạy web, gateway, 6 service, 6 PostgreSQL database, RabbitMQ, Keycloak và Jaeger:

```powershell
docker compose -f compose.yaml up --build -d
docker compose -f compose.yaml ps
```

Thêm Prometheus và Grafana khi cần xem metrics:

```powershell
docker compose -f compose.yaml --profile observability up -d
```

Heap của mỗi JVM được giới hạn để cả hệ thống chạy được trên máy 8 GB.

### 5. Mở giao diện và công cụ

- Cửa hàng: `http://localhost:3000`.
  Trang Quản trị đăng nhập bằng Keycloak với tài khoản demo `admin` / `admin123`; `customer` / `customer123` không có quyền quản trị.
  Tài khoản demo nằm trong `keycloak/bookstore-realm.json`.
- Trang Hệ thống trong cửa hàng hiện tình trạng các service và liên kết tới các công cụ dưới đây.
- Jaeger: `http://localhost:16686`.
- Grafana: `http://localhost:3001`, dashboard "Bookstore microservices" (khi bật profile `observability`).
- Keycloak admin console: `http://localhost:3000/auth/admin/` (tài khoản `admin`, mật khẩu `KEYCLOAK_ADMIN_PASSWORD`).
- Đăng nhập quản trị chỉ chạy trên `localhost`, vì Keycloak đặt cookie `Secure` mà trình duyệt chỉ chấp nhận qua HTTP trên `localhost`.

### 6. Kiểm tra Health Check và Swagger UI

- Health check của gateway và 6 service: `http://localhost:8080/q/health` đến `http://localhost:8086/q/health` (đều trả về `UP`).
- RabbitMQ Management: `http://localhost:15672` (tài khoản `retail`, mật khẩu `RABBITMQ_PASSWORD`).
- Swagger UI: `http://localhost:8081/q/swagger-ui/` (`catalog-service`) và `http://localhost:8083/q/swagger-ui/` (`ai-rag-service`).

### 7. Chạy Unit Test và E2E

```powershell
# Unit test ai-rag-service (23 test)
.\ai-rag-service\mvnw.cmd -f ai-rag-service\pom.xml test

# Unit/Integration test catalog-service (9 test, cần catalog-db đang chạy và nạp biến từ .env)
Get-Content .env | ForEach-Object { if ($_ -match '^([^=]+)=(.*)$') { [Environment]::SetEnvironmentVariable($matches[1], $matches[2], 'Process') } }
.\catalog-service\mvnw.cmd -f catalog-service\pom.xml test
```

Chạy mô phỏng toàn hệ thống trên PowerShell (luồng chính, mô hình hình thoi và các tình huống lỗi):

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\e2e\simulate.ps1
```

Chạy kịch bản E2E trên Git Bash / WSL (cần `curl` và `jq`):

```bash
set -a; source .env; set +a
bash scripts/e2e/commerce-flow.sh
bash scripts/e2e/catalog-ai-contract.sh
```

### 8. Dừng hệ thống

```powershell
docker compose -f compose.yaml --profile observability down
```

## Chạy trên Kubernetes (minikube)

Thư mục `k8s/` chứa manifest kustomize cho phần lõi: database, RabbitMQ, Keycloak, Jaeger, gateway (2 bản), 6 service và web.
Secret lấy từ `.env` ở thư mục gốc, realm lấy từ `keycloak/`.
Cụm nên có ít nhất 4 GB RAM.

```bash
minikube start --memory=4096 --cpus=2
eval $(minikube docker-env)          # PowerShell: & minikube -p minikube docker-env --shell powershell | Invoke-Expression
docker compose -f compose.yaml build # image bookstore/*:latest được build thẳng vào minikube
kubectl kustomize --load-restrictor LoadRestrictionsNone k8s | kubectl apply -f -
kubectl -n bookstore get pods
minikube service -n bookstore web    # mở cửa hàng qua NodePort 30300
```

Đăng nhập quản trị qua Keycloak cần mở cửa hàng bằng `localhost`, ví dụ `kubectl -n bookstore port-forward svc/web 3000:80`.
