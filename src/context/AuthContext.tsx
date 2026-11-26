import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { isSupabaseConfigured } from '@/lib/supabase';
import {
  fetchMyProfile,
  getCurrentSession,
  signInWithEmail,
  signOutSession,
  subscribeToAuthState,
} from '@/repositories/authRepo';
import {
  canRoleDeskPostToChannel,
  type PostChannel,
  type UserDesk,
  type UserProfile,
  type UserRole,
} from '@/types/crm';

interface AuthContextValue {
  loading: boolean;
  configured: boolean;
  userId: string | null;
  profile: UserProfile | null;
  role: UserRole | null;
  userDesk: UserDesk | null;
  canEdit: boolean; // admin or staff
  canAdmin: boolean; // admin only
  isBoss: boolean; // boss (read-only)
  canPostToChannel: (channel: PostChannel) => boolean;
  allowedChannels: PostChannel[];
  profileMissing: boolean;
  signIn: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [userId, setUserId] = useState<string | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [profileMissing, setProfileMissing] = useState(false);

  const loadProfileForUser = useCallback(async (uid: string | null) => {
    if (!uid) {
      setUserId(null);
      setProfile(null);
      setProfileMissing(false);
      setLoading(false);
      return;
    }
    setUserId(uid);
    try {
      const p = await fetchMyProfile(uid);
      setProfile(p);
      setProfileMissing(!p);
    } catch {
      setProfile(null);
      setProfileMissing(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isSupabaseConfigured) {
      setLoading(false);
      return;
    }

    let mounted = true;
    getCurrentSession()
      .then((session) => {
        if (mounted) loadProfileForUser(session?.user?.id ?? null);
      })
      .catch(() => {
        if (mounted) setLoading(false);
      });

    const unsub = subscribeToAuthState((_event, uid) => {
      if (mounted) loadProfileForUser(uid);
    });

    return () => {
      mounted = false;
      unsub();
    };
  }, [loadProfileForUser]);

  const signIn = async (email: string, password: string) => {
    const res = await signInWithEmail(email, password);
    await loadProfileForUser(res.user?.id ?? null);
  };

  const signOut = async () => {
    await signOutSession();
    setUserId(null);
    setProfile(null);
    setProfileMissing(false);
  };

  const refreshProfile = async () => {
    await loadProfileForUser(userId);
  };

  const role = profile?.role ?? null;
  const userDesk = profile?.desk ?? null;
  const canEdit = role === 'admin' || role === 'staff';
  const canAdmin = role === 'admin';
  const isBoss = role === 'boss';

  const canPostToChannel = useCallback(
    (channel: PostChannel) => canRoleDeskPostToChannel(role, userDesk, channel),
    [role, userDesk]
  );

  const allowedChannels: PostChannel[] = (['PASSENGER', 'CARGO'] as PostChannel[]).filter((ch) =>
    canRoleDeskPostToChannel(role, userDesk, ch)
  );

  return (
    <AuthContext.Provider
      value={{
        loading,
        configured: isSupabaseConfigured,
        userId,
        profile,
        role,
        userDesk,
        canEdit,
        canAdmin,
        isBoss,
        canPostToChannel,
        allowedChannels,
        profileMissing,
        signIn,
        signOut,
        refreshProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
