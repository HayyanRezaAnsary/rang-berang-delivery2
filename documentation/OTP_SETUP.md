# OTP setup (MSG91)
1. Register your business, header (sender ID) and both message templates on a DLT portal.
2. Add the approved templates in MSG91. Copy the auth key and template IDs into backend/.env.
3. Set SMS_PROVIDER=msg91. Check the endpoint against MSG91's current docs and test with your own number.
Mock mode prints codes to the server console and is refused in production.
