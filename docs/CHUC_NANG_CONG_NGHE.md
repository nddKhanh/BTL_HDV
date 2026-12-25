# Chức năng và công nghệ

Nhà sách trực tuyến xây dựng theo kiến trúc microservices.
Cách cài đặt và khởi chạy xem ở [README](../README.md).

## Chức năng

### Khách hàng

- Xem 38 đầu sách thuộc 6 danh mục, có ảnh bìa.
  Tìm theo tên, lọc theo danh mục, xem chi tiết sách.
- Giỏ hàng và đặt hàng không cần tài khoản.
  Mỗi đơn có một mã bí mật để xem, thanh toán hoặc hủy.
- Thanh toán giả lập, chọn được thành công hoặc thất bại.
  Thanh toán xong thì tự tạo vận đơn có mã.
- Hủy đơn thì trả hàng về kho.
  Nếu đã thanh toán thì hủy vận đơn và hoàn tiền.
- Nhận thông báo theo từng bước của đơn hàng.
- Trợ lý AI trả lời về chính sách và sách đang bán.
- Giao diện co giãn trên máy tính, máy tính bảng và điện thoại.

### Quản trị

- Đăng nhập bằng Keycloak.
- Thêm, sửa, xóa danh mục và sách; sửa giá, tồn kho và ảnh bìa.
- Nạp FAQ và cập nhật kho tri thức cho AI.

### Vận hành

- Trang Hệ thống hiện tình trạng 7 service và liên kết tới các công cụ giám sát.
- Xem đường đi của một request qua các service.
- Biểu đồ số request, độ trễ, lỗi và trạng thái circuit breaker.

## Công nghệ

| Nhóm | Công nghệ |
|---|---|
| Kiến trúc | API Gateway và 6 service (Catalog, Order, Payment, Shipping, Notification, AI RAG), mỗi service một database riêng |
| Backend | Java 21, Quarkus 3, REST, Hibernate ORM Panache, Flyway, Bean Validation |
| Dữ liệu | PostgreSQL 16 (6 database), pgvector |
| Giao tiếp | REST đồng bộ; RabbitMQ bất đồng bộ với Transactional Outbox, hàng đợi lỗi (DLQ) và consumer chống trùng |
| Điều phối đơn hàng | Saga do Order điều phối, có bước bù trừ (trả kho, hủy vận đơn, hoàn tiền); payment, shipment và giữ kho idempotent theo đơn |
| Độ tin cậy | Circuit breaker, retry và timeout (SmallRye Fault Tolerance) ở gateway và ở các lời gọi từ Order; rate limit ở gateway |
| Bảo mật | Keycloak (OIDC, JWT, PKCE, phân quyền theo role); `X-Internal-Key` giữa các service; `X-Checkout-Key` cho từng đơn; gateway chặn đường dẫn nội bộ |
| AI | RAG với LangChain4j, Gemini và pgvector |
| Quan sát | OpenTelemetry và Jaeger (trace, kể cả câu SQL); Micrometer, Prometheus và Grafana; log có `traceId`; health check; `X-Request-Id` |
| Giao diện | HTML, CSS và JavaScript thuần trên nginx, responsive |
| Triển khai | Docker Compose; Kubernetes (kustomize, minikube) |
| CI/CD và kiểm thử | GitHub Actions (build, unit test, 2 bộ e2e); script mô phỏng các tình huống lỗi; Swagger/OpenAPI |

## Địa chỉ khi chạy bằng Docker Compose

| Thành phần | Địa chỉ |
|---|---|
| Cửa hàng | `http://localhost:3000` |
| API Gateway | `http://localhost:8080` |
| Keycloak | `http://localhost:3000/auth/admin/` |
| Jaeger | `http://localhost:16686` |
| Grafana | `http://localhost:3001` (profile `observability`) |
| Prometheus | `http://localhost:9090` (profile `observability`) |
| RabbitMQ | `http://localhost:15672` |

Tài khoản demo của trang Quản trị: `admin` / `admin123`.
Tài khoản `customer` / `customer123` không có quyền quản trị.

## Giới hạn

- Thanh toán, vận chuyển và thông báo là mô phỏng, không gọi dịch vụ bên ngoài.
- Đăng nhập quản trị chỉ chạy khi mở cửa hàng bằng `localhost`.
- Phần Kubernetes mới kiểm ở bước build manifest, chưa chạy trên cụm thật.
- Trợ lý AI cần `GEMINI_API_KEY` thật để trả lời.
