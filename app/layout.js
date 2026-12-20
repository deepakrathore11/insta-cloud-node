import "./globals.css";

export const metadata = {
  title: "InstaCloud · Share your moments",
  description: "Share moments, stories, profiles, and direct messages with your community.",
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
