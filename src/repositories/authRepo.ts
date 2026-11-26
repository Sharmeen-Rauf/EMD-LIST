import { supabase } from '@/lib/supabase';
import type { UserDesk, UserProfile, UserRole } from '@/types/crm';

export async function signInWithEmail(email: string, password: string) {
  const { data, error } = await supabase.auth.signInWithPassword({
    email: email.trim(),
    password,
  });
  if (error) throw new Error(error.message);
  return data;
}

export async function signOutSession() {
  const { error } = await supabase.auth.signOut();
  if (error) throw new Error(error.message);
}

export async function getCurrentSession() {
  const { data, error } = await supabase.auth.getSession();
  if (error) throw new Error(error.message);
  return data.session;
}

function parseDesk(val: unknown): UserDesk | null {
  if (val === 'PASSENGER' || val === 'CARGO' || val === 'BOTH') return val;
  return null;
}

export async function fetchMyProfile(userId: string): Promise<UserProfile | null> {
  const { data, error } = await supabase
    .from('profiles')
    .select('id, full_name, role, desk, created_at')
    .eq('id', userId)
    .maybeSingle();

  if (error) {
    // Graceful fallback if migration 0007 hasn't run yet
    const fallback = await supabase
      .from('profiles')
      .select('id, full_name, role, created_at')
      .eq('id', userId)
      .maybeSingle();
    if (fallback.error) throw new Error(fallback.error.message);
    if (!fallback.data) return null;
    return {
      id: fallback.data.id,
      fullName: fallback.data.full_name,
      role: fallback.data.role as UserRole,
      desk: null,
      createdAt: fallback.data.created_at,
    };
  }
  if (!data) return null;
  return {
    id: data.id,
    fullName: data.full_name,
    role: data.role as UserRole,
    desk: parseDesk(data.desk),
    createdAt: data.created_at,
  };
}

export async function listAllProfiles(): Promise<UserProfile[]> {
  const { data, error } = await supabase
    .from('profiles')
    .select('id, full_name, role, desk, created_at')
    .order('full_name', { ascending: true });

  if (error) {
    const fallback = await supabase
      .from('profiles')
      .select('id, full_name, role, created_at')
      .order('full_name', { ascending: true });
    if (fallback.error) throw new Error(fallback.error.message);
    return (fallback.data ?? []).map((row) => ({
      id: row.id,
      fullName: row.full_name,
      role: row.role as UserRole,
      desk: null,
      createdAt: row.created_at,
    }));
  }

  return (data ?? []).map((row) => ({
    id: row.id,
    fullName: row.full_name,
    role: row.role as UserRole,
    desk: parseDesk(row.desk),
    createdAt: row.created_at,
  }));
}

export async function updateUserProfileRole(
  profileId: string,
  updates: { fullName?: string; role?: UserRole; desk?: UserDesk | null }
): Promise<void> {
  const payload: Record<string, unknown> = {};
  if (updates.fullName !== undefined) payload.full_name = updates.fullName;
  if (updates.role !== undefined) payload.role = updates.role;
  if (updates.desk !== undefined) payload.desk = updates.desk;
  const { error } = await supabase.from('profiles').update(payload).eq('id', profileId);
  if (error) throw new Error(error.message);
}

export function subscribeToAuthState(
  callback: (event: string, userId: string | null) => void
) {
  const { data } = supabase.auth.onAuthStateChange((event, session) => {
    callback(event, session?.user?.id ?? null);
  });
  return () => data.subscription.unsubscribe();
}
