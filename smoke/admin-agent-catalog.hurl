# Unauthenticated agent catalog access; logged-in paths belong to the integration test.
GET {{base_url}}/_platform/api/admin/agent-catalog

HTTP 401
[Asserts]
header "Content-Type" contains "application/json"
jsonpath "$.statusCode" == 401
jsonpath "$.error" == "Unauthorized"

PUT {{base_url}}/_platform/api/admin/agent-catalog
Origin: {{base_url}}
Content-Type: application/json
{"entries":[]}

HTTP 401
[Asserts]
header "Content-Type" contains "application/json"
jsonpath "$.statusCode" == 401
jsonpath "$.error" == "Unauthorized"
