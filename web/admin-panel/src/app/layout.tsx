import type { Metadata } from 'next';
import './globals.css';
import 'leaflet/dist/leaflet.css';

export const metadata: Metadata = {
  title: 'Guzar Express — Admin Panel (Kattaqo‘rg‘on)',
  description: 'Kattaqo‘rg‘on yetkazib berish tizimi boshqaruv paneli',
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
