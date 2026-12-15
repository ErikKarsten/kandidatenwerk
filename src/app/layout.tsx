import type { Metadata } from "next";
import { Geist_Mono, Inter } from "next/font/google";
import "./globals.css";
import { cn } from "@/lib/utils";
import { TooltipProvider } from "@/components/ui/tooltip";

const inter = Inter({ subsets: ["latin"], variable: "--font-sans" });

// Paket 133: Geist (Sans) entfernt - wurde nirgends verwendet (--font-sans ist Inter),
// aber bei jedem Seitenaufruf vorgeladen. Geist Mono nur für die seltenen font-mono-Stellen,
// deshalb ohne Vorladen.
const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
  preload: false,
});

export const metadata: Metadata = {
  title: "Kandidatenwerk",
  description: "Recruiting & Kandidaten-Management",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="de"
      className={cn(
        "h-full antialiased",
        geistMono.variable,
        inter.variable,
        "font-sans"
      )}
    >
      <body className="h-full" style={{ backgroundColor: "#f0f4f8" }}>
        <TooltipProvider>{children}</TooltipProvider>
      </body>
    </html>
  );
}
