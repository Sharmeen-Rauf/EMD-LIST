import React, { useState } from 'react';
import { Camera, Layers, Plane, Plus, Save, Shield, Trash2, Users } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { createAirlineQuick, deleteAirlineAdmin, updateAirline } from '@/repositories/airlinesRepo';
import { updateUserProfileRole } from '@/repositories/authRepo';
import { triggerManualSnapshot } from '@/repositories/dashboardRepo';
import { saveAppSettings } from '@/repositories/settingsRepo';
import {
  DESK_LABELS,
  POOL_LABELS,
  RECIPIENT_POOLS,
  ROLE_LABELS,
  type Airline,
  type AppSettings,
  type DashboardPoolSummary,
  type PostChannel,
  type PostTemplate,
  type RecipientPool,
  type UserDesk,
  type UserProfile,
  type UserRole,
} from '@/types/crm';
import {
  AirlineChip,
  Badge,
  Button,
  Card,
  Input,
  PoolBadge,
  Select,
} from '@/components/ui/primitives';
import { computeLivePoolClusterSizing } from '@/utils/clusterEngine';
import { getTodayISO } from '@/utils/date';

export function SettingsPage({
  settings,
  profiles,
  airlines,
  poolSummaries,
  theme,
  onChangeTheme,
  onGlobalRefresh,
}: {
  settings: AppSettings;
  profiles: UserProfile[];
  airlines: Airline[];
  poolSummaries: DashboardPoolSummary[];
  theme: 'light' | 'dark';
  onChangeTheme: (t: 'light' | 'dark') => void;
  onGlobalRefresh: () => void;
}) {
  const { canAdmin, canEdit, profile } = useAuth();
  const { toast, confirm } = useToast();

  const [sizeByPool, setSizeByPool] = useState<Record<RecipientPool, number>>({
    ...settings.clusterSizeByPool,
  });
  const [patternByPool, setPatternByPool] = useState<Record<RecipientPool, string>>({
    ...settings.namingPatternByPool,
  });
  const [expiryWarnDays, setExpiryWarnDays] = useState(settings.expiryWarnDays);
  const [templates, setTemplates] = useState<PostTemplate[]>(settings.templates);
  const [saving, setSaving] = useState(false);

  // Add Airline form
  const [newAirlineName, setNewAirlineName] = useState('');
  const [newAirlineCode, setNewAirlineCode] = useState('');
  const [newAirlineColor, setNewAirlineColor] = useState('#0284c7');

  const poolEmailCount = (pool: RecipientPool) =>
    poolSummaries.find((p) => p.pool === pool)?.totalEmails ?? 0;

  const handleSaveSettings = async () => {
    setSaving(true);
    try {
      await saveAppSettings({
        clusterSizeByPool: {
          PASSENGER: Math.max(5, Math.min(500, Number(sizeByPool.PASSENGER) || 165)),
          CARGO: Math.max(5, Math.min(500, Number(sizeByPool.CARGO) || 145)),
        },
        namingPatternByPool: patternByPool,
        expiryWarnDays: Math.max(1, Number(expiryWarnDays) || 7),
        templates,
      });
      onGlobalRefresh();
      toast({
        title: 'Pool settings saved to Supabase',
        description: 'Existing clusters stay unchanged until you explicitly run Rebuild Clusters.',
        variant: 'success',
      });
    } catch (err) {
      toast({
        title: 'Save failed',
        description: err instanceof Error ? err.message : 'Admin role required',
        variant: 'error',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleRoleChange = async (userId: string, role: UserRole) => {
    try {
      await updateUserProfileRole(userId, { role });
      onGlobalRefresh();
      toast({ title: `Updated user role to ${ROLE_LABELS[role]}`, variant: 'success' });
    } catch (err) {
      toast({
        title: 'Role update failed',
        description: err instanceof Error ? err.message : 'Admin role required',
        variant: 'error',
      });
    }
  };

  const handleDeskChange = async (userId: string, rawDesk: string) => {
    const desk: UserDesk | null =
      rawDesk === 'PASSENGER' || rawDesk === 'CARGO' || rawDesk === 'BOTH' ? rawDesk : null;
    try {
      await updateUserProfileRole(userId, { desk });
      onGlobalRefresh();
      toast({
        title: desk ? `Assigned user to ${DESK_LABELS[desk]}` : 'Cleared user desk assignment',
        variant: 'success',
      });
    } catch (err) {
      toast({
        title: 'Desk update failed',
        description: err instanceof Error ? err.message : 'Admin role required',
        variant: 'error',
      });
    }
  };

  const handleAddAirline = async () => {
    if (!newAirlineName.trim()) return;
    try {
      const created = await createAirlineQuick({
        name: newAirlineName,
        code: newAirlineCode,
        brandColor: newAirlineColor,
      });
      setNewAirlineName('');
      setNewAirlineCode('');
      onGlobalRefresh();
      toast({ title: `Added airline ${created.name} (${created.code})`, variant: 'success' });
    } catch (err) {
      toast({
        title: 'Add airline failed',
        description: err instanceof Error ? err.message : 'Error',
        variant: 'error',
      });
    }
  };

  return (
    <div className="space-y-6 max-w-5xl">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white">
          Workspace Settings, Desks &amp; Airlines
        </h1>
        <p className="text-xs text-slate-500">
          Assign operators to Passenger Desk (Qurban) or Cargo Desk (Subhan), manage airlines, and configure pool sizing.
        </p>
      </div>

      {/* UI Theme Preference */}
      <Card className="p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold">Display Theme (Local Preference)</h2>
          <p className="text-xs text-slate-500">
            Stored locally for your browser only — all business data lives exclusively in Supabase.
          </p>
        </div>
        <Select
          value={theme}
          onChange={(e) => onChangeTheme(e.target.value as 'light' | 'dark')}
          className="text-xs font-semibold"
        >
          <option value="light">Light Mode</option>
          <option value="dark">Dark Mode</option>
        </Select>
      </Card>

      {/* Team Profiles, Roles & Desk Ownership */}
      <Card className="p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-sky-500" />
            <h2 className="text-sm font-bold">Team Accounts, Roles &amp; Desks ({profiles.length})</h2>
          </div>
          <Badge variant="navy">
            <Shield className="h-3 w-3" /> Public Sign-Up Disabled
          </Badge>
        </div>
        <p className="text-xs text-slate-500">
          Staff operators locked to <strong>Passenger Desk</strong> (e.g. Qurban) can only post to PAX-01..18; <strong>Cargo Desk</strong> (e.g. Subhan) can only post to CGO-01..04. Admins can override.
        </p>

        <div className="overflow-auto rounded-xl border border-slate-200 dark:border-slate-800">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-[11px] uppercase text-slate-500 dark:bg-slate-800">
              <tr>
                <th className="px-4 py-2.5">Full Name</th>
                <th className="px-4 py-2.5">Role</th>
                <th className="px-4 py-2.5">Assigned Desk</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {profiles.map((u) => (
                <tr key={u.id}>
                  <td className="px-4 py-2.5">
                    <div className="font-semibold">
                      {u.fullName}{' '}
                      {u.id === profile?.id && <Badge variant="sky">You</Badge>}
                    </div>
                    <div className="font-mono text-[10px] text-slate-400">{u.id}</div>
                  </td>
                  <td className="px-4 py-2.5">
                    {canAdmin ? (
                      <Select
                        value={u.role}
                        onChange={(e) => handleRoleChange(u.id, e.target.value as UserRole)}
                        className="py-1 text-xs font-semibold"
                      >
                        <option value="admin">Admin (Full Access)</option>
                        <option value="staff">Staff (Edit, Desk-Scoped)</option>
                        <option value="boss">Boss (Read-Only)</option>
                      </Select>
                    ) : (
                      <Badge variant={u.role === 'admin' ? 'sky' : u.role === 'staff' ? 'emerald' : 'purple'}>
                        {ROLE_LABELS[u.role]}
                      </Badge>
                    )}
                  </td>
                  <td className="px-4 py-2.5">
                    {canAdmin ? (
                      <Select
                        value={u.desk ?? ''}
                        onChange={(e) => handleDeskChange(u.id, e.target.value)}
                        className="py-1 text-xs font-semibold"
                      >
                        <option value="">None / Unassigned</option>
                        <option value="PASSENGER">Passenger Desk (PAX-01..18)</option>
                        <option value="CARGO">Cargo Desk (CGO-01..04)</option>
                        <option value="BOTH">Both Desks</option>
                      </Select>
                    ) : (
                      <Badge variant={u.desk === 'CARGO' ? 'emerald' : u.desk === 'PASSENGER' ? 'purple' : 'default'}>
                        {u.desk ? DESK_LABELS[u.desk] : 'Unassigned'}
                      </Badge>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Airlines Directory (Editable by Staff/Admin; Batik Air default for Passenger) */}
      <Card className="p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Plane className="h-4 w-4 text-fuchsia-600" />
            <h2 className="text-sm font-bold">Airlines Directory ({airlines.length})</h2>
          </div>
          <Badge variant="purple">Default: Batik Air → Passenger Desk</Badge>
        </div>

        {canEdit && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60">
            <Input
              value={newAirlineName}
              onChange={(e) => setNewAirlineName(e.target.value)}
              placeholder="Airline name (e.g. Air Arabia)"
              className="flex-1 min-w-[180px] py-1.5 text-xs"
            />
            <Input
              value={newAirlineCode}
              onChange={(e) => setNewAirlineCode(e.target.value.toUpperCase())}
              placeholder="Code (G9)"
              maxLength={4}
              className="w-24 py-1.5 font-mono text-xs uppercase"
            />
            <input
              type="color"
              value={newAirlineColor}
              onChange={(e) => setNewAirlineColor(e.target.value)}
              className="h-8 w-10 rounded-lg border border-slate-200 cursor-pointer"
              title="Brand color"
            />
            <Button size="xs" variant="primary" onClick={handleAddAirline} disabled={!newAirlineName.trim()}>
              <Plus className="h-3.5 w-3.5" /> Add Airline
            </Button>
          </div>
        )}

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {airlines.map((a) => (
            <div
              key={a.id}
              className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs dark:border-slate-800"
            >
              <div className="flex items-center gap-2 min-w-0">
                <AirlineChip
                  name={a.name}
                  code={a.code}
                  color={a.brandColor}
                  logoUrl={a.logoUrl}
                />
                {a.isDefaultForDesk && (
                  <Badge variant={a.isDefaultForDesk === 'CARGO' ? 'emerald' : 'purple'}>
                    Default · {a.isDefaultForDesk}
                  </Badge>
                )}
              </div>
              {canAdmin && !a.id.startsWith('fallback-') && (
                <div className="flex items-center gap-1 shrink-0">
                  <Select
                    value={a.isDefaultForDesk ?? ''}
                    onChange={async (e) => {
                      const val = e.target.value;
                      const deskDef: PostChannel | null =
                        val === 'PASSENGER' || val === 'CARGO' ? val : null;
                      await updateAirline(a.id, { isDefaultForDesk: deskDef });
                      onGlobalRefresh();
                      toast({ title: `Updated default desk for ${a.name}`, variant: 'success' });
                    }}
                    className="py-0.5 text-[10px]"
                  >
                    <option value="">Optional</option>
                    <option value="PASSENGER">Default: PAX</option>
                    <option value="CARGO">Default: CGO</option>
                  </Select>
                  <button
                    onClick={async () => {
                      const ok = await confirm({
                        title: `Delete ${a.name}?`,
                        message: 'Existing posts keep their text; this removes the airline from dropdowns.',
                        confirmLabel: 'Delete',
                        destructive: true,
                      });
                      if (!ok) return;
                      await deleteAirlineAdmin(a.id);
                      onGlobalRefresh();
                      toast({ title: `Deleted ${a.name}`, variant: 'info' });
                    }}
                    className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      </Card>

      {/* Admin Pool Cluster Sizing & Templates */}
      {canAdmin && (
        <>
          <Card className="p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Layers className="h-4 w-4 text-sky-500" />
                <h2 className="text-sm font-bold">Recipient Pool Cluster Sizing &amp; Naming Patterns</h2>
              </div>
              <Button
                size="xs"
                variant="outline"
                onClick={async () => {
                  await triggerManualSnapshot(getTodayISO());
                  onGlobalRefresh();
                  toast({ title: 'Daily snapshot captured', variant: 'success' });
                }}
              >
                <Camera className="h-3.5 w-3.5" /> Take Snapshot Now
              </Button>
            </div>
            <p className="text-xs text-slate-500">
              Editing the pool size previews the cluster count live without altering your running clusters until you explicitly run <strong>Rebuild Clusters</strong> and confirm.
            </p>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {RECIPIENT_POOLS.map((pool) => {
                const emailCnt = poolEmailCount(pool);
                const sizing = computeLivePoolClusterSizing(emailCnt, sizeByPool[pool]);
                return (
                  <div
                    key={pool}
                    className="rounded-xl border border-slate-200 p-4 space-y-3 dark:border-slate-800"
                  >
                    <div className="flex items-center justify-between">
                      <PoolBadge pool={pool} />
                      <span className="text-[11px] text-slate-500">{POOL_LABELS[pool]}</span>
                    </div>
                    <div>
                      <label className="text-xs font-semibold">
                        Emails per Cluster (Default: {pool === 'CARGO' ? 145 : 165})
                      </label>
                      <Input
                        type="number"
                        min={5}
                        max={500}
                        className="mt-1"
                        value={sizeByPool[pool]}
                        onChange={(e) =>
                          setSizeByPool((p) => ({ ...p, [pool]: Number(e.target.value) }))
                        }
                      />
                    </div>
                    <div>
                      <label className="text-xs font-semibold">Naming Pattern</label>
                      <Input
                        className="mt-1 font-mono text-xs"
                        value={patternByPool[pool]}
                        onChange={(e) =>
                          setPatternByPool((p) => ({ ...p, [pool]: e.target.value }))
                        }
                      />
                      <p className="mt-1 text-[10px] text-slate-400">
                        Default: <code>{pool === 'CARGO' ? 'CGO-{NUM}' : 'PAX-{NUM}'}</code> →{' '}
                        {pool === 'CARGO' ? 'CGO-01 .. CGO-04' : 'PAX-01 .. PAX-18'}
                      </p>
                    </div>
                    <div className="rounded-lg bg-slate-50 px-3 py-2 text-xs font-semibold text-sky-700 dark:bg-slate-800 dark:text-sky-300">
                      Live Preview: {sizing.summaryLine}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="max-w-xs">
              <label className="text-xs font-semibold">EMD Expiry Warning Window (Days)</label>
              <Input
                type="number"
                min={1}
                max={90}
                className="mt-1"
                value={expiryWarnDays}
                onChange={(e) => setExpiryWarnDays(Number(e.target.value))}
              />
            </div>
          </Card>

          <Card className="p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold">Daily Post Templates</h2>
              <div className="flex gap-2">
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() =>
                    setTemplates((p) => [
                      ...p,
                      {
                        id: `tpl-${Date.now()}`,
                        name: 'Custom Template',
                        category: 'Notice',
                        body: 'Date: {date}\nCluster: {cluster} ({pool})\nRecipients: {recipient_count}\nActive EMDs: {active_emd_count}\n\n{emd_summary}',
                      },
                    ])
                  }
                >
                  <Plus className="h-3.5 w-3.5" /> Add Template
                </Button>
                <Button size="xs" variant="primary" onClick={handleSaveSettings} disabled={saving}>
                  <Save className="h-3.5 w-3.5" /> {saving ? 'Saving...' : 'Save All Settings'}
                </Button>
              </div>
            </div>

            <div className="space-y-3">
              {templates.map((tpl, idx) => (
                <div
                  key={tpl.id}
                  className="rounded-xl border border-slate-200 p-3.5 space-y-2 dark:border-slate-800"
                >
                  <div className="flex items-center gap-2">
                    <Input
                      value={tpl.name}
                      onChange={(e) =>
                        setTemplates((prev) =>
                          prev.map((t, i) => (i === idx ? { ...t, name: e.target.value } : t))
                        )
                      }
                      className="max-w-xs py-1 text-xs font-semibold"
                    />
                    <button
                      onClick={() => setTemplates((prev) => prev.filter((_, i) => i !== idx))}
                      className="ml-auto rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                  <textarea
                    rows={4}
                    value={tpl.body}
                    onChange={(e) =>
                      setTemplates((prev) =>
                        prev.map((t, i) => (i === idx ? { ...t, body: e.target.value } : t))
                      )
                    }
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 p-2.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              ))}
            </div>
          </Card>
        </>
      )}
    </div>
  );
}
