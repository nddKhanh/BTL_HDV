# Mô phỏng toàn hệ thống qua API Gateway: luồng chính, mô hình hình thoi và các tình huống lỗi.
# Chạy tại thư mục gốc dự án khi Docker Compose đã lên: .\scripts\e2e\simulate.ps1
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Set-Location (Join-Path $PSScriptRoot '..\..')

$envMap = @{}
Get-Content .env | ForEach-Object { if ($_ -match '^([^#=]+)=(.*)$') { $envMap[$matches[1]] = $matches[2] } }
$gateway = 'http://localhost:8080'
$internal = @{ 'X-Internal-Key' = $envMap['INTERNAL_API_KEY'] }
$admin = @{ 'X-Admin-Key' = $envMap['ADMIN_API_KEY'] }
$book = '11111111-1111-4111-8111-111111111111'
$script:failed = 0

function Invoke-Api([string]$Method, [string]$Url, $Headers = @{}, [string]$Body = '') {
    $curlArgs = @('-s', '-m', '70', '-X', $Method, $Url, '-H', 'Content-Type: application/json', '-w', '\n%{http_code} %{time_total}')
    foreach ($k in $Headers.Keys) { $curlArgs += @('-H', "${k}: $($Headers[$k])") }
    if ($Body) { $lines = @($Body | & curl.exe @curlArgs --data-binary '@-') } else { $lines = @(& curl.exe @curlArgs) }
    $status = $lines[-1] -split ' '
    $text = if ($lines.Count -gt 1) { $lines[0..($lines.Count - 2)] -join "`n" } else { '' }
    $json = $null
    if ($text -match '^\s*[\{\[]') { $json = $text | ConvertFrom-Json }
    [pscustomobject]@{ Status = [int]$status[0]; Ms = [int](1000 * [double]::Parse($status[1], [Globalization.CultureInfo]::InvariantCulture)); Json = $json; Text = $text }
}
function Step([string]$Title) { Write-Host "`n== $Title" -ForegroundColor Cyan }
function Check([string]$Name, [bool]$Ok, [string]$Detail = '') {
    if (-not $Ok) { $script:failed++ }
    $mark = if ($Ok) { 'PASS' } else { 'FAIL' }
    $color = if ($Ok) { 'Green' } else { 'Red' }
    Write-Host "  [$mark] $Name$(if ($Detail) { "  ->  $Detail" })" -ForegroundColor $color
}
function Wait-Until([scriptblock]$Condition, [int]$Seconds = 90) {
    $end = (Get-Date).AddSeconds($Seconds)
    while ((Get-Date) -lt $end) { if (& $Condition) { return $true }; Start-Sleep -Milliseconds 500 }
    return $false
}
function Wait-Healthy([int]$Port) { Wait-Until { (Invoke-Api GET "http://localhost:$Port/q/health").Status -eq 200 } }
function Compose { $ErrorActionPreference = 'Continue'; & docker compose @args 2>&1 | Out-Null }
function Sql([string]$Service, [string]$User, [string]$Db, [string]$Query) { (& docker compose exec -T $Service psql -U $User -d $Db -tAc $Query | Out-String).Trim() }
function New-Order([int]$Quantity = 1) {
    Invoke-Api POST "$gateway/api/orders" @{} ('{"customerEmail":"khach@example.test","shippingAddress":"So 1 Cau Dien, Ha Noi","items":[{"productId":"' + $book + '","quantity":' + $Quantity + '}]}')
}
function Get-Stock { (Invoke-Api GET "$gateway/api/products/$book").Json.availableStock }
function Get-Events([string]$Id) { @((Invoke-Api GET "http://localhost:8086/internal/notifications/$Id" $internal).Json | ForEach-Object { $_.eventType }) }

Step 'KB1. Kiểm tra trạng thái gateway và 6 microservice'
foreach ($port in 8080..8086) { Check "Cổng $port /q/health" (Wait-Healthy $port) 'UP' }

Step 'KB2. API Gateway định tuyến và chặn API nội bộ'
$r = Invoke-Api GET "$gateway/api/products"
Check 'GET /api/products -> catalog-service' ($r.Status -eq 200 -and $r.Json.items.Count -ge 3) "HTTP $($r.Status), $($r.Json.items.Count) sản phẩm, $($r.Ms) ms"
$r = Invoke-Api GET "$gateway/internal/ai/products" $internal
Check 'GET /internal/... bị chặn tại gateway' ($r.Status -eq 404) "HTTP $($r.Status) $($r.Json.error.code)"
$r = Invoke-Api POST "$gateway/api/admin/categories" @{} '{"name":"x"}'
Check 'API quản trị thiếu X-Admin-Key' ($r.Status -eq 401) "HTTP $($r.Status) $($r.Json.error.code)"
$r = Invoke-Api GET "$gateway/api/products/khong-ton-tai" @{ 'X-Request-Id' = 'demo-req-001' }
Check 'X-Request-Id đi xuyên từ gateway tới service' ($r.Json.error.requestId -eq 'demo-req-001') "requestId=$($r.Json.error.requestId)"

Step 'KB3. Đặt hàng -> thanh toán -> hủy đơn (Saga điều phối)'
$stock = Get-Stock
$o = New-Order 2; $id = $o.Json.id; $key = @{ 'X-Checkout-Key' = $o.Json.checkoutKey }
Check 'Đặt hàng' ($o.Status -eq 201 -and $o.Json.status -eq 'CONFIRMED') "HTTP $($o.Status), đơn $($o.Json.status), $($o.Json.totalVnd) VND"
Check 'Tồn kho bị trừ 2' ((Get-Stock) -eq $stock - 2) "$stock -> $(Get-Stock)"
$r = Invoke-Api GET "$gateway/api/orders/$id" @{ 'X-Checkout-Key' = 'sai-khoa' }
Check 'Tra cứu bằng checkout key sai' ($r.Status -eq 401) "HTTP $($r.Status)"
$r = Invoke-Api GET "$gateway/api/orders/$id" $key
Check 'Tra cứu đúng key, không trả lại checkoutKey' ($r.Status -eq 200 -and -not $r.Json.checkoutKey) "HTTP $($r.Status), đơn $($r.Json.status)"
$p = Invoke-Api POST "$gateway/api/orders/$id/pay" $key '{"method":"CARD","simulateFailure":false}'
Check 'Thanh toán' ($p.Json.order.status -eq 'PAID' -and $p.Json.payment.status -eq 'AUTHORIZED' -and $p.Json.shipment.status -eq 'CREATED') "đơn $($p.Json.order.status), payment $($p.Json.payment.status), shipment $($p.Json.shipment.status) $($p.Json.shipment.trackingCode)"
$c = Invoke-Api POST "$gateway/api/orders/$id/cancel" $key
$pay = (Invoke-Api GET "http://localhost:8084/internal/payments/$id" $internal).Json.status
$ship = (Invoke-Api GET "http://localhost:8085/internal/shipments/$id" $internal).Json.status
Check 'Hủy đơn và bù trừ' ($c.Json.status -eq 'CANCELLED' -and $pay -eq 'REFUNDED' -and $ship -eq 'CANCELLED') "đơn $($c.Json.status), payment $pay, shipment $ship"
Check 'Tồn kho được hoàn' ((Get-Stock) -eq $stock) "$(Get-Stock)"
$ok = Wait-Until { (Get-Events $id).Count -eq 3 } 20
Check 'Notification nhận 3 sự kiện qua RabbitMQ' $ok ((Get-Events $id) -join ', ')

Step 'KB4. Mô hình hình thoi: Gateway -> (Order, AI RAG) -> Catalog'
$null = Sql 'ai-db' 'knowledge' 'knowledge_db' "delete from knowledge_documents where source_type='PRODUCT'"
$orderBody = '{"customerEmail":"khach@example.test","shippingAddress":"So 1 Cau Dien, Ha Noi","items":[{"productId":"' + $book + '","quantity":1}]}'
$left = Start-Job { param($u, $b) $b | & curl.exe -s -o NUL -w '%{http_code} %{time_total}' -X POST $u -H 'Content-Type: application/json' --data-binary '@-' } -ArgumentList "$gateway/api/orders", $orderBody
$right = Start-Job { param($u, $k) & curl.exe -s -o NUL -w '%{http_code} %{time_total}' -X POST $u -H 'Content-Type: application/json' -H "X-Admin-Key: $k" } -ArgumentList "$gateway/api/admin/knowledge/reindex", $envMap['ADMIN_API_KEY']
$null = Wait-Job $left, $right -Timeout 90
$l = Receive-Job $left; $ri = Receive-Job $right; Remove-Job $left, $right -Force
$docs = Sql 'ai-db' 'knowledge' 'knowledge_db' "select count(*) from knowledge_documents where source_type='PRODUCT'"
$active = [string](Invoke-Api GET "$gateway/api/products?size=1").Json.total
Check 'Đỉnh 1 Gateway nhận đồng thời 2 nhánh' ([bool]$l -and [bool]$ri) 'POST /api/orders và POST /api/admin/knowledge/reindex'
Check 'Đỉnh 2 Order: Gateway -> Order -> Catalog (C1, C2)' ($l -like '201*') "HTTP/giây: $l"
Check 'Đỉnh 3 AI RAG: Gateway -> AI RAG -> Catalog (C5)' ($docs -eq $active) "$docs/$active sản phẩm được đồng bộ vào knowledge_db"
Check 'Đỉnh 4 Catalog phục vụ cả 2 nhánh' ((Get-Stock) -eq $stock - 1 -and $docs -eq $active) "tồn kho $stock -> $(Get-Stock)"
Write-Host "  [INFO] Bước tạo embedding gọi Gemini: HTTP/giây $ri (cần GEMINI_API_KEY thật để trả 200)" -ForegroundColor Yellow

Step 'KB5. Notification ngừng hoạt động: đơn hàng không bị ảnh hưởng'
Compose stop notification-service
$o = New-Order; $id = $o.Json.id
Check 'Đặt hàng khi Notification tắt' ($o.Status -eq 201) "HTTP $($o.Status), $($o.Ms) ms"
Compose start notification-service
$null = Wait-Healthy 8086
$ok = Wait-Until { (Get-Events $id).Count -eq 1 }
Check 'Bật lại: sự kiện được giao bù từ hàng đợi' $ok ((Get-Events $id) -join ', ')

Step 'KB6. RabbitMQ ngừng hoạt động: Transactional Outbox giữ sự kiện'
Compose stop rabbitmq
$o = New-Order; $id = $o.Json.id
$wait = Sql 'order-db' 'orders' 'order_db' "select count(*) from outbox_events where order_id='$id' and published_at is null"
Check 'Đặt hàng khi broker tắt' ($o.Status -eq 201 -and $wait -eq '1') "HTTP $($o.Status), outbox chờ gửi: $wait"
Compose start rabbitmq
$ok = Wait-Until { (Get-Events $id).Count -eq 1 } 120
Check 'Bật lại: outbox tự gửi bù' $ok ((Get-Events $id) -join ', ')

Step 'KB7. Shipping lỗi giữa chừng khi thanh toán: bù trừ khi hủy'
$o = New-Order; $id = $o.Json.id; $key = @{ 'X-Checkout-Key' = $o.Json.checkoutKey }
Compose stop shipping-service
$p = Invoke-Api POST "$gateway/api/orders/$id/pay" $key '{"method":"CARD","simulateFailure":false}'
$pay = (Invoke-Api GET "http://localhost:8084/internal/payments/$id" $internal).Json.status
Check 'Thanh toán dở dang' ($p.Status -eq 503 -and $pay -eq 'AUTHORIZED') "HTTP $($p.Status), payment $pay"
Compose start shipping-service
$null = Wait-Healthy 8085
# Order's shipping circuit may still be open for a few seconds; a client retries on 503.
$null = Wait-Until { $script:c = Invoke-Api POST "$gateway/api/orders/$id/cancel" $key; $script:c.Status -ne 503 } 30
$pay = (Invoke-Api GET "http://localhost:8084/internal/payments/$id" $internal).Json.status
Check 'Hủy đơn hoàn lại tiền đã giữ' ($c.Json.status -eq 'CANCELLED' -and $pay -eq 'REFUNDED') "đơn $($c.Json.status), payment $pay"

Step 'KB8. Catalog ngừng hoạt động: circuit breaker tại gateway'
Compose stop catalog-service
$codes = @(); 1..6 | ForEach-Object { $r = Invoke-Api GET "$gateway/api/products"; $codes += "$($r.Json.error.code) $($r.Ms)ms" }
Check 'Mạch ngắt sau các lần lỗi liên tiếp' ($codes[-1] -like 'CIRCUIT_OPEN*') "lần 1: $($codes[0]); lần 6: $($codes[-1])"
Compose start catalog-service
$null = Wait-Healthy 8081
$ok = Wait-Until { (Invoke-Api GET "$gateway/api/products").Status -eq 200 } 40
Check 'Mạch tự đóng khi Catalog hoạt động lại' $ok 'HTTP 200'

Step 'KB9. Giới hạn tần suất tại gateway (120 yêu cầu/phút/địa chỉ)'
$codes = @(& curl.exe -s -o NUL -w '%{http_code}\n' "$gateway/api/khong-co?n=[1-300]" | Group-Object | ForEach-Object { "$($_.Name) x$($_.Count)" })
Check 'Gửi 300 yêu cầu liên tiếp' ([bool]($codes -like '429*')) ($codes -join ', ')

Write-Host ''
if ($script:failed) { Write-Host "KẾT QUẢ: $($script:failed) kiểm tra không đạt" -ForegroundColor Red; exit 1 }
Write-Host 'KẾT QUẢ: tất cả kiểm tra đều đạt' -ForegroundColor Green
