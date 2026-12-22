# Unauthenticated account deletion; logged-in paths belong to the integration test.
DELETE {{base_url}}/_platform/api/admin/users/abcdefghijkl
Origin: {{base_url}}
Content-Type: application/json
{"email":"zhang.san@example.com"}

HTTP 401
[Asserts]
header "Content-Type" contains "application/json"
jsonpath "$.statusCode" == 401
jsonpath "$.error" == "Unauthorized"
