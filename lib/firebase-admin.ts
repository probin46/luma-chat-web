import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore, FieldValue, Timestamp } from "firebase-admin/firestore";
import { getMessaging } from "firebase-admin/messaging";

export function getAdmin() {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!raw) throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON is not configured");
  const credentials = JSON.parse(raw);
  const app = getApps()[0] ?? initializeApp({ credential: cert(credentials), projectId: credentials.project_id });
  return {
    auth: getAuth(app),
    db: getFirestore(app),
    messaging: getMessaging(app),
    FieldValue,
    Timestamp,
  };
}
