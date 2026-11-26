import {
  getPoolForList,
  type Agent,
  type AgentContact,
  type AgentList,
  type FinalStatus,
} from '@/types/crm';
import { normalizeExistingClusterName } from './clusterEngine';

const CITY_ALIASES: Record<string, string> = {
  khi: 'Karachi',
  karachi: 'Karachi',
  lhe: 'Lahore',
  lahore: 'Lahore',
  isb: 'Islamabad',
  islamabad: 'Islamabad',
  rwp: 'Rawalpindi',
  rawalpindi: 'Rawalpindi',
  pew: 'Peshawar',
  peshawar: 'Peshawar',
  lyp: 'Faisalabad',
  faisalabad: 'Faisalabad',
  mux: 'Multan',
  multan: 'Multan',
  skt: 'Sialkot',
  sialkot: 'Sialkot',
  uet: 'Quetta',
  quetta: 'Quetta',
  hdd: 'Hyderabad',
  hyderabad: 'Hyderabad',
  abbottabad: 'Abbottabad',
  abbotabad: 'Abbottabad',
  gujranwala: 'Gujranwala',
  gujrat: 'Gujrat',
  sargodha: 'Sargodha',
  bahawalpur: 'Bahawalpur',
  sukkur: 'Sukkur',
  mirpur: 'Mirpur',
  mardan: 'Mardan',
  jhelum: 'Jhelum',
  sahiwal: 'Sahiwal',
  wah: 'Wah Cantt',
  'wah cantt': 'Wah Cantt',
  'd.g. khan': 'D.G. Khan',
  'dera ghazi khan': 'D.G. Khan',
  'd.i. khan': 'D.I. Khan',
  'rahim yar khan': 'Rahim Yar Khan',
  swat: 'Swat',
  mingora: 'Swat',
};

export function normalizeCity(raw: unknown): string {
  const s = String(raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s || s === '-' || s.toLowerCase() === 'n/a' || s.toLowerCase() === 'null') {
    return 'Unspecified';
  }
  const lower = s.toLowerCase();
  if (CITY_ALIASES[lower]) return CITY_ALIASES[lower];
  return lower.replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function normalizePhone(raw: unknown): string {
  const s = String(raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s || s === '-' || s.toLowerCase() === 'n/a') return '';
  return s.replace(/^0092[\s-]?/, '+92 ').replace(/^92(\d{10})$/, '+92 $1').trim();
}

export function normalizeEmail(raw: unknown): string {
  const s = String(raw ?? '')
    .replace(/^mailto:/i, '')
    .replace(/[\r\n\t\s]+/g, '')
    .trim()
    .toLowerCase();
  if (!s || !s.includes('@')) return '';
  return s;
}

export function normalizeFinalStatus(raw: unknown, hasValidEmail = true): FinalStatus {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s) return hasValidEmail ? 'Active' : 'No Email';
  if (s === 'active' || s === 'valid' || s === 'ok' || s === 'deliverable') return 'Active';
  if (s.includes('doubt') || s.includes('verify') || s.includes('risky') || s.includes('catch')) {
    return 'Doubtful';
  }
  if (s.includes('no email') || s.includes('no_email') || s === 'missing' || s === 'none') {
    return 'No Email';
  }
  if (s.includes('dead') || s.includes('invalid') || s.includes('bounce') || s.includes('inactive')) {
    return 'Dead';
  }
  return hasValidEmail ? 'Active' : 'No Email';
}

export function normalizeAgencyName(raw: string): string {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/\(pvt\)\s*ltd\.?/g, ' ')
    .replace(/\bpvt\.?\s*ltd\.?/g, ' ')
    .replace(/\bprivate\s+limited\b/g, ' ')
    .replace(/\blimited\b|\bltd\.?\b|\binc\.?\b|\bco\.?\b/g, ' ')
    .replace(/\btravels?\b|\btours?\b|\bservices?\b|\binternational\b|\bint'?l\b|\bholidays?\b|\bair\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function getDeliverableContacts(
  agent: Agent,
  includeDoubtful = false
): AgentContact[] {
  const list =
    agent.contacts && agent.contacts.length > 0
      ? agent.contacts
      : [
          {
            id: `${agent.id}-c0`,
            name: agent.contactPerson,
            email: agent.email,
            phone: agent.phone,
            finalStatus: agent.finalStatus,
            list: agent.list,
            pool: getPoolForList(agent.list),
            clusterId: agent.clusterId,
            clusterName: agent.clusterName,
          },
        ];

  return list.filter((c) => {
    if (!c.email) return false;
    if (c.finalStatus === 'Active') return true;
    if (includeDoubtful && c.finalStatus === 'Doubtful') return true;
    return false;
  });
}

export function getAgentActiveRecipientCount(agent: Agent, includeDoubtful = false): number {
  const contacts = getDeliverableContacts(agent, includeDoubtful);
  if (contacts.length > 0) return contacts.length;
  if (agent.finalStatus === 'Active' && agent.email) return 1;
  if (includeDoubtful && agent.finalStatus === 'Doubtful' && agent.email) return 1;
  return 0;
}

export function deriveCompanyFinalStatus(contacts: AgentContact[]): FinalStatus {
  if (contacts.some((c) => c.finalStatus === 'Active')) return 'Active';
  if (contacts.some((c) => c.finalStatus === 'Doubtful')) return 'Doubtful';
  if (contacts.some((c) => c.finalStatus === 'Dead')) return 'Dead';
  return 'No Email';
}

export interface CrossListOverlapMatch {
  candidateAgent: Agent;
  matchedExistingAgent: Agent;
  matchReason: 'Email' | 'Agency Name' | 'Email & Name';
  matchedEmail?: string;
}

export function detectCrossListOverlaps(
  incomingAgents: Agent[],
  existingAgents: Agent[],
  targetExistingLists: AgentList[]
): CrossListOverlapMatch[] {
  const targetSet = new Set(targetExistingLists);
  const pool = existingAgents.filter((a) => targetSet.has(a.list));

  const byEmail = new Map<string, Agent>();
  const byName = new Map<string, Agent>();

  for (const existing of pool) {
    const emails = [
      normalizeEmail(existing.email),
      ...(existing.contacts ?? []).map((c) => normalizeEmail(c.email)),
    ].filter(Boolean);
    for (const em of emails) {
      if (!byEmail.has(em)) byEmail.set(em, existing);
    }
    const normName = normalizeAgencyName(existing.name);
    if (normName.length >= 4 && !byName.has(normName)) {
      byName.set(normName, existing);
    }
  }

  const matches: CrossListOverlapMatch[] = [];
  for (const cand of incomingAgents) {
    const candEmails = [
      normalizeEmail(cand.email),
      ...(cand.contacts ?? []).map((c) => normalizeEmail(c.email)),
    ].filter(Boolean);

    let emailHit: Agent | undefined;
    let matchedEmail: string | undefined;
    for (const em of candEmails) {
      const hit = byEmail.get(em);
      if (hit) {
        emailHit = hit;
        matchedEmail = em;
        break;
      }
    }

    const normName = normalizeAgencyName(cand.name);
    const nameHit = normName.length >= 4 ? byName.get(normName) : undefined;

    if (emailHit && nameHit) {
      matches.push({
        candidateAgent: cand,
        matchedExistingAgent: emailHit,
        matchReason: 'Email & Name',
        matchedEmail,
      });
    } else if (emailHit) {
      matches.push({
        candidateAgent: cand,
        matchedExistingAgent: emailHit,
        matchReason: 'Email',
        matchedEmail,
      });
    } else if (nameHit) {
      matches.push({
        candidateAgent: cand,
        matchedExistingAgent: nameHit,
        matchReason: 'Agency Name',
      });
    }
  }
  return matches;
}

/**
 * PASSENGER POOL OVERLAP RULE:
 * Ensures the same email appears ONLY ONCE across the Passenger pool (IATA + Non-IATA combined).
 * When an email exists in both IATA and Non-IATA, ALWAYS keeps the IATA tag and reports exact
 * merged duplicates so the user sees how many duplicates were merged.
 */
export interface PassengerDedupeResult {
  dedupedAgents: Agent[];
  mergedCount: number;
  mergedItems: Array<{
    email: string;
    keptList: AgentList;
    keptAgency: string;
    droppedList: AgentList;
    droppedAgency: string;
  }>;
}

export function dedupePassengerPoolAgents(params: {
  iataAgents: Agent[];
  nonIataAgents: Agent[];
}): PassengerDedupeResult {
  const seenEmail = new Map<string, { list: AgentList; agency: string }>();
  const mergedItems: PassengerDedupeResult['mergedItems'] = [];
  const keptAgents: Agent[] = [];

  // Process IATA first so IATA tag ALWAYS wins over Non-IATA on duplicate email!
  const ordered = [...params.iataAgents, ...params.nonIataAgents];

  for (const agent of ordered) {
    const keptContacts: AgentContact[] = [];
    for (const c of agent.contacts) {
      const em = normalizeEmail(c.email);
      if (!em || c.finalStatus === 'Dead' || c.finalStatus === 'No Email') {
        keptContacts.push(c);
        continue;
      }
      const prev = seenEmail.get(em);
      if (prev) {
        mergedItems.push({
          email: em,
          keptList: prev.list,
          keptAgency: prev.agency,
          droppedList: agent.list,
          droppedAgency: agent.name,
        });
      } else {
        seenEmail.set(em, { list: agent.list, agency: agent.name });
        keptContacts.push(c);
      }
    }

    if (keptContacts.length > 0) {
      keptAgents.push({
        ...agent,
        contacts: keptContacts,
        email: keptContacts[0]?.email ?? agent.email,
      });
    }
  }

  return {
    dedupedAgents: keptAgents,
    mergedCount: mergedItems.length,
    mergedItems,
  };
}

export interface PreparedImportResult {
  agents: Agent[];
  rawRowCount: number;
  rawActiveContacts: number;
  detectedClusterNames: string[];
  rowsWithExistingCluster: number;
  mergedDuplicateEmails: Array<{ email: string; keptAgency: string; mergedFrom: string }>;
  groupedCargoCompanies: number;
  errors: Array<{ row: number; reason: string }>;
}

/**
 * Transforms raw mapped rows from BSP-PK (IATA), TAAP (Non-IATA), or ACAAP (Cargo) into
 * clean Agent + AgentContact entities, preserving any existing Cluster / Group No column!
 */
export function prepareImportedAgents(params: {
  rows: Record<string, unknown>[];
  list: AgentList;
  mapping: Record<string, string>;
  namingPattern?: string;
}): PreparedImportResult {
  const { rows, list, mapping, namingPattern } = params;
  const pool = getPoolForList(list);
  const errors: Array<{ row: number; reason: string }> = [];
  const mergedDuplicateEmails: Array<{ email: string; keptAgency: string; mergedFrom: string }> = [];
  const seenEmailsInList = new Map<string, { agencyName: string; agentRef: Agent }>();
  const detectedClusterSet = new Set<string>();
  let rowsWithExistingCluster = 0;

  const getVal = (row: Record<string, unknown>, field: string) => {
    const col = mapping[field];
    return col ? row[col] : '';
  };

  let rawActiveContacts = 0;

  if (list === 'CARGO') {
    const companies = new Map<string, Agent>();
    let seq = 0;

    rows.forEach((row, idx) => {
      const companyName = String(getVal(row, 'name') ?? '').trim();
      const memberNo = String(getVal(row, 'code') ?? '').trim();
      const sr = String(getVal(row, 'sr') ?? '').trim();
      const email = normalizeEmail(getVal(row, 'email'));
      const rep = String(getVal(row, 'contactPerson') ?? '').trim();
      const designation = String(getVal(row, 'designation') ?? '').trim();
      const phone = normalizePhone(getVal(row, 'phone'));
      const cell = normalizePhone(getVal(row, 'cell'));
      const city = normalizeCity(getVal(row, 'city'));
      const finalStatus = normalizeFinalStatus(getVal(row, 'finalStatus'), Boolean(email));
      const existingCluster = normalizeExistingClusterName(
        getVal(row, 'cluster'),
        pool,
        namingPattern
      );
      if (existingCluster) {
        detectedClusterSet.add(existingCluster);
        rowsWithExistingCluster++;
      }

      const notes = [
        String(getVal(row, 'notes') ?? '').trim(),
        String(getVal(row, 'sourceNote') ?? '').trim(),
      ]
        .filter(Boolean)
        .join(' | ');

      if (!companyName) {
        errors.push({ row: idx + 2, reason: 'Missing Company name' });
        return;
      }

      if (finalStatus === 'Active') rawActiveContacts++;

      if (email && seenEmailsInList.has(email)) {
        const prev = seenEmailsInList.get(email)!;
        mergedDuplicateEmails.push({
          email,
          keptAgency: prev.agencyName,
          mergedFrom: companyName,
        });
        const existingContact = prev.agentRef.contacts.find((c) => c.email === email);
        if (existingContact) {
          if (!existingContact.phone && phone) existingContact.phone = phone;
          if (!existingContact.cell && cell) existingContact.cell = cell;
          if (!existingContact.sourceClusterName && existingCluster) {
            existingContact.sourceClusterName = existingCluster;
          }
          if (finalStatus === 'Active' && existingContact.finalStatus !== 'Active') {
            existingContact.finalStatus = 'Active';
          }
        }
        return;
      }

      const groupKey = memberNo
        ? `mem:${memberNo.toLowerCase()}`
        : `name:${normalizeAgencyName(companyName) || companyName.toLowerCase()}`;

      const contact: AgentContact = {
        id: `cnt-${Date.now()}-${idx}`,
        list: 'CARGO',
        pool: 'CARGO',
        clusterId: null,
        sourceClusterName: existingCluster,
        name: rep || companyName,
        designation,
        email,
        phone: phone || cell,
        cell,
        finalStatus,
        emailStatus: String(getVal(row, 'emailStatus') ?? '').trim(),
        bestEmailStatus: String(getVal(row, 'bestEmailStatus') ?? '').trim(),
        tombaScore: String(getVal(row, 'tombaScore') ?? '').trim(),
        activeScore: String(getVal(row, 'activeScore') ?? '').trim(),
        note: notes,
      };

      const existing = companies.get(groupKey);
      if (existing) {
        existing.contacts.push(contact);
        existing.finalStatus = deriveCompanyFinalStatus(existing.contacts);
        existing.status = existing.finalStatus === 'Active' ? 'Active' : 'Inactive';
        if (!existing.email && email) existing.email = email;
        if (finalStatus === 'Active' && (!existing.email || existing.contacts[0].finalStatus !== 'Active')) {
          if (email) existing.email = email;
        }
        if (!existing.phone && (phone || cell)) existing.phone = phone || cell;
        if (existing.city === 'Unspecified' && city !== 'Unspecified') existing.city = city;
        if (!existing.clusterName && existingCluster) existing.clusterName = existingCluster;
        if (email) seenEmailsInList.set(email, { agencyName: existing.name, agentRef: existing });
      } else {
        seq++;
        const code = memberNo || `CGO-${sr || seq}`;
        const agent: Agent = {
          id: `agt-cargo-${Date.now()}-${seq}`,
          name: companyName,
          code,
          list: 'CARGO',
          pool: 'CARGO',
          city,
          contactPerson: rep || companyName,
          phone: phone || cell,
          email,
          contacts: [contact],
          clusterId: null,
          clusterName: existingCluster || undefined,
          finalStatus,
          status: finalStatus === 'Active' ? 'Active' : 'Inactive',
          notes,
          meta: {
            memberClass: String(getVal(row, 'memberClass') ?? '').trim(),
            region: String(getVal(row, 'region') ?? '').trim(),
            designation,
            cell,
            emailStatus: contact.emailStatus,
            bestEmailStatus: contact.bestEmailStatus,
            mxValid: String(getVal(row, 'mxValid') ?? '').trim(),
            freeProvider: String(getVal(row, 'freeProvider') ?? '').trim(),
            tombaScore: contact.tombaScore,
            activeScore: contact.activeScore,
            sourceNote: String(getVal(row, 'sourceNote') ?? '').trim(),
          },
        };
        companies.set(groupKey, agent);
        if (email) seenEmailsInList.set(email, { agencyName: agent.name, agentRef: agent });
      }
    });

    const agents = Array.from(companies.values());
    return {
      agents,
      rawRowCount: rows.length,
      rawActiveContacts,
      detectedClusterNames: Array.from(detectedClusterSet).sort(),
      rowsWithExistingCluster,
      mergedDuplicateEmails,
      groupedCargoCompanies: agents.length,
      errors,
    };
  }

  // IATA (BSP-PK) or Non-IATA (TAAP) -> PASSENGER pool
  const agents: Agent[] = [];
  let seq = 0;

  rows.forEach((row, idx) => {
    const name = String(getVal(row, 'name') ?? '').trim();
    const rawCode = String(getVal(row, 'code') ?? '').trim();
    const sr = String(getVal(row, 'sr') ?? '').trim();
    const email = normalizeEmail(getVal(row, 'email'));
    const phone = normalizePhone(getVal(row, 'phone'));
    const city = normalizeCity(getVal(row, 'city'));
    const rep = String(getVal(row, 'contactPerson') ?? '').trim();
    const finalStatus = normalizeFinalStatus(getVal(row, 'finalStatus'), Boolean(email));
    const notes = String(getVal(row, 'notes') ?? '').trim();
    const existingCluster = normalizeExistingClusterName(
      getVal(row, 'cluster'),
      pool,
      namingPattern
    );
    if (existingCluster) {
      detectedClusterSet.add(existingCluster);
      rowsWithExistingCluster++;
    }

    if (!name) {
      errors.push({ row: idx + 2, reason: 'Missing Agent / Agency Name' });
      return;
    }
    if (finalStatus === 'Active') rawActiveContacts++;

    if (email && seenEmailsInList.has(email)) {
      const prev = seenEmailsInList.get(email)!;
      mergedDuplicateEmails.push({
        email,
        keptAgency: prev.agencyName,
        mergedFrom: name,
      });
      if (!prev.agentRef.phone && phone) prev.agentRef.phone = phone;
      if (notes && !prev.agentRef.notes.includes(notes)) {
        prev.agentRef.notes = [prev.agentRef.notes, notes].filter(Boolean).join(' | ');
      }
      if (prev.agentRef.contacts[0] && !prev.agentRef.contacts[0].sourceClusterName && existingCluster) {
        prev.agentRef.contacts[0].sourceClusterName = existingCluster;
      }
      if (finalStatus === 'Active' && prev.agentRef.finalStatus !== 'Active') {
        prev.agentRef.finalStatus = 'Active';
        prev.agentRef.status = 'Active';
        if (prev.agentRef.contacts[0]) prev.agentRef.contacts[0].finalStatus = 'Active';
      }
      return;
    }

    seq++;
    const code =
      rawCode || (list === 'NON_IATA' ? `NI-${sr || String(10000 + seq)}` : `IATA-${sr || seq}`);

    const contact: AgentContact = {
      id: `cnt-${Date.now()}-${idx}`,
      list,
      pool: 'PASSENGER',
      clusterId: null,
      sourceClusterName: existingCluster,
      name: rep || name,
      email,
      phone,
      finalStatus,
      emailStatus: String(getVal(row, 'emailStatus') ?? '').trim(),
      bestEmailStatus: String(getVal(row, 'bestEmailStatus') ?? '').trim(),
      tombaScore: String(getVal(row, 'tombaScore') ?? '').trim(),
      activeScore: String(getVal(row, 'activeScore') ?? '').trim(),
    };

    const agent: Agent = {
      id: `agt-${list.toLowerCase()}-${Date.now()}-${seq}`,
      name,
      code,
      list,
      pool: 'PASSENGER',
      city,
      contactPerson: rep || 'Desk Manager',
      phone,
      email,
      contacts: [contact],
      clusterId: null,
      clusterName: existingCluster || undefined,
      finalStatus,
      status: finalStatus === 'Active' ? 'Active' : 'Inactive',
      notes,
      meta: {
        registerDate: String(getVal(row, 'registerDate') ?? '').trim(),
        agentType: String(getVal(row, 'agentType') ?? '').trim(),
        cash: String(getVal(row, 'cash') ?? '').trim(),
        address1: String(getVal(row, 'address1') ?? '').trim(),
        address2: String(getVal(row, 'address2') ?? '').trim(),
        zone: String(getVal(row, 'zone') ?? '').trim(),
        emailStatus: contact.emailStatus,
        bestEmailStatus: contact.bestEmailStatus,
        mxValid: String(getVal(row, 'mxValid') ?? '').trim(),
        freeProvider: String(getVal(row, 'freeProvider') ?? '').trim(),
        tombaScore: contact.tombaScore,
        activeScore: contact.activeScore,
      },
    };

    agents.push(agent);
    if (email) seenEmailsInList.set(email, { agencyName: agent.name, agentRef: agent });
  });

  return {
    agents,
    rawRowCount: rows.length,
    rawActiveContacts,
    detectedClusterNames: Array.from(detectedClusterSet).sort(),
    rowsWithExistingCluster,
    mergedDuplicateEmails,
    groupedCargoCompanies: 0,
    errors,
  };
}
