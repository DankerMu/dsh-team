# The deployment command's local entry, reached from this machine without its token.
POST {{base_url}}/_platform/local/account-delete
Content-Type: application/json
{"email":"zhang.san@example.com"}

HTTP 401
[Asserts]
header "Content-Type" contains "application/json"
jsonpath "$.statusCode" == 401
jsonpath "$.error" == "Unauthorized"
jsonpath "$.message" == "Unauthorized"
