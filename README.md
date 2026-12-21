# Luma Chat Web

Next.js web client for the Luma Chat Firebase project.

## Features
- Firebase email/password sign-in and account creation
- Real-time chat list and message streams
- Profile editing
- Shareable chat, profile, group and channel URL entry points
- Server-side Firebase Admin notification endpoint
- Production source maps disabled and baseline security headers

## Required configuration
Set the Firebase Web App config in Vercel as NEXT_PUBLIC_FIREBASE_* . Register a Web app in Firebase Console for project luma-chat-2b103 and use its exact web appId and API key. Set FIREBASE_SERVICE_ACCOUNT_JSON as a server-only sensitive environment variable for notification delivery. Never commit service-account credentials.

## Important integration notes
This web client authenticates with Firebase Authentication. Existing mobile accounts that were created only as local/mock sessions in the Flutter app are not automatically Firebase Authentication accounts; those accounts need a secure, server-verified account-link migration before they can sign in on web. QR/device approval also requires a matching approval flow in the mobile app.

Deploy Firestore rules from firestore.rules after reviewing compatibility with the current mobile client. Rules are the actual data-security boundary; UI checks are not.

## Run
npm install, then npm run dev.
