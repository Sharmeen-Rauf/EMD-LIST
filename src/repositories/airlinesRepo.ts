import { supabase } from '@/lib/supabase';
import type { Airline, PostChannel } from '@/types/crm';

export const FALLBACK_AIRLINES: Airline[] = [
  {
    id: 'fallback-batik',
    name: 'Batik Air',
    code: 'OD',
    brandColor: '#c026d3',
    logoUrl: '',
    isDefaultForDesk: 'PASSENGER',
  },
  {
    id: 'fallback-ek',
    name: 'Emirates SkyCargo',
    code: 'EK',
    brandColor: '#dc2626',
    logoUrl: '',
    isDefaultForDesk: 'CARGO',
  },
];

function mapAirlineRow(r: Record<string, unknown>): Airline {
  const def = r.is_default_for_desk;
  return {
    id: String(r.id),
    name: String(r.name),
    code: String(r.code ?? '').toUpperCase(),
    brandColor: String(r.brand_color || '#c026d3'),
    logoUrl: String(r.logo_url ?? ''),
    isDefaultForDesk: def === 'PASSENGER' || def === 'CARGO' ? def : null,
    createdAt: r.created_at ? String(r.created_at) : undefined,
  };
}

export async function listAirlines(): Promise<Airline[]> {
  const { data, error } = await supabase
    .from('airlines')
    .select('*')
    .order('is_default_for_desk', { ascending: false, nullsFirst: false })
    .order('name', { ascending: true });

  if (error) return [];
  return ((data ?? []) as Array<Record<string, unknown>>).map(mapAirlineRow);
}

/**
 * 2-click "+ New airline" directly from the Post Studio form (Staff & Admin allowed via RLS).
 */
export async function createAirlineQuick(input: {
  name: string;
  code: string;
  brandColor?: string;
  logoUrl?: string;
  isDefaultForDesk?: PostChannel | null;
}): Promise<Airline> {
  const cleanName = input.name.trim();
  const cleanCode = input.code.trim().toUpperCase().slice(0, 4) || cleanName.slice(0, 2).toUpperCase();
  if (!cleanName) throw new Error('Airline name is required');

  const { data, error } = await supabase
    .from('airlines')
    .insert({
      name: cleanName,
      code: cleanCode,
      brand_color: input.brandColor || '#0ea5e9',
      logo_url: input.logoUrl?.trim() || '',
      is_default_for_desk: input.isDefaultForDesk ?? null,
    })
    .select('*')
    .single();

  if (error) throw new Error(error.message);
  return mapAirlineRow(data as Record<string, unknown>);
}

export async function updateAirline(
  airlineId: string,
  updates: {
    name?: string;
    code?: string;
    brandColor?: string;
    logoUrl?: string;
    isDefaultForDesk?: PostChannel | null;
  }
): Promise<void> {
  const payload: Record<string, unknown> = {};
  if (updates.name !== undefined) payload.name = updates.name.trim();
  if (updates.code !== undefined) payload.code = updates.code.trim().toUpperCase().slice(0, 4);
  if (updates.brandColor !== undefined) payload.brand_color = updates.brandColor;
  if (updates.logoUrl !== undefined) payload.logo_url = updates.logoUrl.trim();
  if (updates.isDefaultForDesk !== undefined) payload.is_default_for_desk = updates.isDefaultForDesk;

  // Clear previous default for that desk if promoting a new default
  if (updates.isDefaultForDesk) {
    await supabase
      .from('airlines')
      .update({ is_default_for_desk: null })
      .eq('is_default_for_desk', updates.isDefaultForDesk)
      .neq('id', airlineId);
  }

  const { error } = await supabase.from('airlines').update(payload).eq('id', airlineId);
  if (error) throw new Error(error.message);
}

export async function deleteAirlineAdmin(airlineId: string): Promise<void> {
  const { error } = await supabase.from('airlines').delete().eq('id', airlineId);
  if (error) throw new Error(error.message);
}
