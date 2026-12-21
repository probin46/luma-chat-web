import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Luma Chat",
  description: "A secure place to connect on Luma Chat.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
