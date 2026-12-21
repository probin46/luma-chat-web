# Luma Chat Web

Next.js app and Vercel serverless notification API for Luma Chat.

## Notification API

POST /api/notifications/message

Headers:
- Authorization: Bearer <Firebase ID token>
- Content-Type: application/json

Body:
`{"chatId":"...","messageId":"..."}`

The endpoint verifies the Firebase ID token, confirms the authenticated user owns the message, applies a per-user request limit, checks recipient mute/notification settings, and sends FCM through Firebase Admin.

Configure the sensitive Vercel environment variable `FIREBASE_SERVICE_ACCOUNT_JSON` with a service-account JSON belonging to Firebase project `luma-chat-2b103`. Never place service-account credentials in browser code or commit them to Git.

The mobile app must call this endpoint after each successful message write. Until the Vercel deployment URL is available and the mobile app's API base URL is configured, this endpoint is not yet live.
