'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Lock, Phone, Store } from 'lucide-react';
import { apiFetch, AuthUser, saveAuth } from '@/lib/api';

const DEMO_VENDORS = [
  { label: 'Umid Kafe', phone: '+998902222221' },
  { label: 'Osh Markazi', phone: '+998902222222' },
  { label: 'Guzar Supermarket', phone: '+998902222223' },
];

export default function VendorLoginPage() {
  const router = useRouter();
  const [phone, setPhone] = useState('+998902222221');
  const [password, setPassword] = useState('123456');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const data = await apiFetch<{ accessToken: string; user: AuthUser }>(
        '/auth/login',
        {
          method: 'POST',
          body: JSON.stringify({ phone, password }),
        },
      );
      if (data.user.role !== 'VENDOR_OWNER' || !data.user.vendorId) {
        throw new Error('Faqat Kafe / Do‘kon egasi hisobi bilan kirish mumkin');
      }
      saveAuth(data.accessToken, data.user);
      router.push('/');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-amber-500 to-orange-600 px-4">
      <div className="w-full max-w-md bg-white rounded-2xl shadow-2xl p-8 border border-amber-100">
        <div className="flex items-center gap-3 mb-6">
          <div className="w-12 h-12 rounded-xl bg-amber-500 text-white flex items-center justify-center">
            <Store className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-900">
              Guzar Express — Hamkor
            </h1>
            <p className="text-xs text-slate-500">
              Kafe, Oshxona va Do‘konlar Kabineti
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">
              Telefon raqami
            </label>
            <div className="relative">
              <Phone className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
              <input
                type="text"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="w-full pl-9 pr-3 py-2.5 rounded-lg border border-slate-300 text-sm focus:ring-2 focus:ring-amber-500 focus:border-amber-500 outline-none"
                required
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">
              Parol
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full pl-9 pr-3 py-2.5 rounded-lg border border-slate-300 text-sm focus:ring-2 focus:ring-amber-500 focus:border-amber-500 outline-none"
                required
              />
            </div>
          </div>

          {error && (
            <div className="p-3 rounded-lg bg-rose-50 text-rose-700 text-sm border border-rose-200">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full py-2.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-white font-semibold text-sm transition disabled:opacity-60"
          >
            {loading ? 'Kirilmoqda...' : 'Kabinetga Kirish'}
          </button>
        </form>

        <div className="mt-5 pt-4 border-t border-slate-100">
          <div className="text-xs text-slate-500 mb-2">
            Tezkor demo kirish (parol: 123456):
          </div>
          <div className="flex flex-wrap gap-2">
            {DEMO_VENDORS.map((dv) => (
              <button
                key={dv.phone}
                type="button"
                onClick={() => {
                  setPhone(dv.phone);
                  setPassword('123456');
                }}
                className="px-2.5 py-1 rounded-md bg-amber-50 text-amber-800 border border-amber-200 text-xs font-medium hover:bg-amber-100"
              >
                {dv.label}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
