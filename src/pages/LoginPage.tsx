import React, { useState } from 'react';
import { AlertTriangle, Lock, Mail, Plane, ShieldCheck } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { Button, Card, Input } from '@/components/ui/primitives';

export function LoginPage() {
  const { signIn, configured, profileMissing, signOut } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      await signIn(email, password);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed. Check your credentials.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-[#061024] via-[#0b1b3a] to-[#132c5c] p-4">
      <div className="w-full max-w-md space-y-5">
        {/* Brand */}
        <div className="text-center">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-sky-400 to-sky-600 shadow-lg shadow-sky-500/30">
            <Plane className="h-7 w-7 text-white -rotate-12" />
          </div>
          <h1 className="mt-4 text-2xl font-extrabold tracking-tight text-white">
            AeroDesk <span className="text-sky-400">CRM</span>
          </h1>
          <p className="mt-1 text-xs font-medium text-sky-200/80">
            Live Airline Sales &amp; Support Operations · IATA · Non-IATA · Cargo
          </p>
        </div>

        <Card className="border-white/10 bg-white/98 p-6 shadow-2xl dark:bg-slate-900">
          {!configured ? (
            <div className="space-y-3 text-xs">
              <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-amber-900">
                <AlertTriangle className="h-5 w-5 shrink-0 text-amber-600" />
                <div>
                  <p className="font-bold">Supabase environment variables not configured</p>
                  <p className="mt-1 leading-relaxed">
                    Create a <code className="rounded bg-amber-100 px-1">.env</code> file (see{' '}
                    <code className="rounded bg-amber-100 px-1">.env.example</code>) with:
                  </p>
                  <pre className="mt-2 rounded-lg bg-slate-900 p-2.5 text-[11px] text-sky-300 overflow-x-auto">
{`VITE_SUPABASE_URL=https://YOUR_PROJECT.supabase.co
VITE_SUPABASE_ANON_KEY=YOUR_ANON_KEY`}
                  </pre>
                  <p className="mt-2 text-[11px]">
                    Then restart <code className="rounded bg-amber-100 px-1">npm run dev</code>. See{' '}
                    <strong>README.md</strong> for Supabase migration &amp; Vercel deployment steps.
                  </p>
                </div>
              </div>
            </div>
          ) : profileMissing ? (
            <div className="space-y-4 text-center">
              <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-left text-xs text-rose-800">
                <p className="font-bold">Profile not provisioned yet</p>
                <p className="mt-1 leading-relaxed">
                  Your account signed in, but no row exists in <code className="font-mono">public.profiles</code> for your user ID. Ask an administrator to assign your role (<code>admin</code>, <code>staff</code>, or <code>boss</code>) in Supabase.
                </p>
              </div>
              <Button variant="outline" className="w-full" onClick={() => signOut()}>
                Sign Out
              </Button>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  Team Sign In
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Authorized desk staff, admins, and management only.
                </p>
              </div>

              {error && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700">
                  {error}
                </div>
              )}

              <div>
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Work Email
                </label>
                <div className="relative mt-1">
                  <Mail className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                  <Input
                    type="email"
                    required
                    autoComplete="email"
                    placeholder="name@airline.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="pl-9"
                  />
                </div>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Password
                </label>
                <div className="relative mt-1">
                  <Lock className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                  <Input
                    type="password"
                    required
                    autoComplete="current-password"
                    placeholder="••••••••"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="pl-9"
                  />
                </div>
              </div>

              <Button type="submit" size="lg" variant="primary" className="w-full" disabled={submitting}>
                {submitting ? 'Signing in...' : 'Sign In to AeroDesk'}
              </Button>

              <div className="flex items-center justify-center gap-1.5 pt-1 text-[11px] text-slate-400">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
                <span>Protected by Supabase Auth &amp; Postgres Row Level Security · Sign-up disabled</span>
              </div>
            </form>
          )}
        </Card>
      </div>
    </div>
  );
}
