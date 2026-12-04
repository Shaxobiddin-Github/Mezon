import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Guzar Express — Kafe va Do‘kon Paneli',
  description: 'Kattaqo‘rg‘on hamkor kafe va do‘konlari uchun buyurtmalar boshqaruv paneli',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="uz">
      <body>{children}</body>
    </html>
  );
}
