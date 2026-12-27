import type { Metadata } from "next";
import { Montserrat } from "next/font/google";
import "./globals.css";

// Same typeface as the storefront.
const montserrat = Montserrat({
  subsets: ["latin"],
  variable: "--font-montserrat",
});

export const metadata: Metadata = {
  title: "色卡工作台",
  description: "为 Shopify 产品按颜色配置主图区媒体与实拍展示视频",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN" className={montserrat.variable}>
      <body>{children}</body>
    </html>
  );
}
