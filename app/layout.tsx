import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Burj Khalifa Car Climb",
  description: "A one-button 3D arcade car climb built with Next.js, TypeScript, and Three.js."
};

type RootLayoutProps = Readonly<{
  children: React.ReactNode;
}>;

export default function RootLayout({ children }: RootLayoutProps) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
