import * as XLSX from 'xlsx';
import {
  CHANNEL_LABELS,
  LIST_LABELS,
  POOL_SHORT_LABELS,
  type AgentList,
  type Cluster,
  type ClusterRecipientRow,
  type ClusterStat,
  type ComputedEmd,
  type PostDelivery,
} from '@/types/crm';
import { formatDate, getTodayISO } from './date';

function autosizeColumns(rows: Record<string, unknown>[]): XLSX.ColInfo[] {
  if (rows.length === 0) return [];
  const keys = Object.keys(rows[0]);
  return keys.map((k) => {
    let maxLen = k.length;
    for (let i = 0; i < Math.min(rows.length, 200); i++) {
      const val = rows[i][k];
      const len = val == null ? 0 : String(val).length;
      if (len > maxLen) maxLen = len;
    }
    return { wch: Math.min(Math.max(maxLen + 2, 12), 45) };
  });
}

function appendSheet(wb: XLSX.WorkBook, name: string, rows: Record<string, unknown>[]) {
  const safeRows = rows.length > 0 ? rows : [{ Info: 'No records available' }];
  const ws = XLSX.utils.json_to_sheet(safeRows);
  ws['!cols'] = autosizeColumns(safeRows);
  XLSX.utils.book_append_sheet(wb, ws, name.slice(0, 31));
}

/**
 * Builds an Excel workbook for a single Cluster (BCC Recipient Batch).
 * IMPORTANT: Always includes the `Type` column (IATA / Non-IATA / Cargo) on every recipient row!
 */
export function buildClusterRecipientsWorkbook(params: {
  cluster: ClusterStat | Cluster;
  recipients: ClusterRecipientRow[];
  emds: ComputedEmd[];
  deliveries: PostDelivery[];
}): XLSX.WorkBook {
  const { cluster, recipients, emds, deliveries } = params;
  const wb = XLSX.utils.book_new();

  appendSheet(
    wb,
    'Cluster Recipients',
    recipients.map((r, idx) => ({
      '#': idx + 1,
      Cluster: cluster.name,
      Pool: POOL_SHORT_LABELS[cluster.pool],
      Type: LIST_LABELS[r.list],
      Email: r.email,
      'Agent / Company': r.agentName,
      Code: r.agentCode,
      City: r.city,
      'Contact Person': r.contactPerson,
      Designation: r.designation,
      Phone: r.phone,
      Status: r.finalStatus,
    }))
  );

  appendSheet(
    wb,
    'Active EMDs',
    emds.map((e) => ({
      'EMD Number': e.number,
      Type: LIST_LABELS[e.list],
      Agent: e.agentName,
      Code: e.agentCode,
      Airline: e.airline,
      Reference: e.reference,
      Amount: e.amount,
      Currency: e.currency,
      'Issue Date': formatDate(e.issueDate),
      'Valid Until': formatDate(e.validUntil),
      'Days Left': e.daysLeft,
      Status: e.status,
      Flag: e.flag,
      Remarks: e.remarks,
    }))
  );

  appendSheet(
    wb,
    'Post History',
    deliveries.map((d) => ({
      Date: formatDate(d.date),
      Time: d.sentAt ?? '—',
      Channel: CHANNEL_LABELS[d.channel],
      Pool: POOL_SHORT_LABELS[d.pool],
      'Sent By': d.sentBy ?? '—',
      Status: d.status,
      Text: d.text,
    }))
  );

  return wb;
}

export function exportClusterExcel(params: {
  cluster: ClusterStat | Cluster;
  recipients: ClusterRecipientRow[];
  emds: ComputedEmd[];
  deliveries: PostDelivery[];
}) {
  const wb = buildClusterRecipientsWorkbook(params);
  XLSX.writeFile(wb, `${params.cluster.name}_Recipients_${formatDate(getTodayISO())}.xlsx`);
}

export function exportPostsHistoryExcel(
  deliveries: PostDelivery[],
  clustersById: Map<string, { name: string }>
) {
  const wb = XLSX.utils.book_new();
  appendSheet(
    wb,
    'Posts Log',
    deliveries.map((d) => ({
      Date: formatDate(d.date),
      Time: d.sentAt ?? '—',
      Channel: CHANNEL_LABELS[d.channel],
      Pool: POOL_SHORT_LABELS[d.pool],
      Cluster: clustersById.get(d.clusterId)?.name ?? d.clusterName ?? d.clusterId,
      'Sent By': d.sentBy ?? '—',
      Status: d.status,
      'Post Text': d.text,
    }))
  );
  XLSX.writeFile(wb, `AeroDesk_Posts_History_${formatDate(getTodayISO())}.xlsx`);
}

export function downloadAgentsTemplate(list: AgentList) {
  const wb = XLSX.utils.book_new();
  if (list === 'IATA') {
    appendSheet(wb, 'Results', [
      {
        Code: '27-3 4512 1',
        Name: 'Al-Falah Travels & Tours',
        'Register date': '2018-04-12',
        Type: 'HE',
        Cash: 'NO',
        'Address 1': 'Shahrah-e-Faisal',
        'Address 2': 'PECHS Block 6',
        City: 'Karachi',
        'E-mail': 'bsp@alfalahtravels.pk',
        Phone: '+92 300 1234567',
        Cluster: 'PAX-01',
        Email_Status: 'Valid',
        Best_Email_Status: 'Valid',
        MX_Valid: 'TRUE',
        Free_Provider: 'FALSE',
        Tomba_Score: 95,
        Active_Score: 92,
        Final_Status: 'Active',
        Notes: 'Corporate desk',
      },
    ]);
  } else if (list === 'NON_IATA') {
    appendSheet(wb, 'Results', [
      {
        Sr: 1,
        Agency: 'Madina Express Travels',
        Representative: 'Usman Farooq',
        City: 'Lahore',
        Zone: 'North',
        Type: 'Corporate',
        Phone: '+92 321 9876543',
        Email: 'desk@madinaexpress.pk',
        Cluster: 'PAX-01',
        Email_Status: 'Valid',
        Best_Email_Status: 'Valid',
        MX_Valid: 'TRUE',
        Free_Provider: 'FALSE',
        Tomba_Score: 88,
        Active_Score: 85,
        Final_Status: 'Active',
        Notes: 'TAAP member',
      },
    ]);
  } else {
    appendSheet(wb, 'Results', [
      {
        Sr: 1,
        Email: 'cargo@indusfreight.pk',
        Company: 'Indus Air Cargo (Pvt) Ltd',
        Representative: 'Sana Tariq',
        Designation: 'Operations Manager',
        Class: 'Corporate',
        Region: 'Region A',
        City: 'Sialkot',
        Phone: '+92 52 4567890',
        Cell: '+92 333 7654321',
        'Member No': 'ACAAP-0412',
        Cluster: 'CGO-01',
        Note: 'Sports goods exporter',
        Email_Status: 'Valid',
        Best_Email_Status: 'Valid',
        MX_Valid: 'TRUE',
        Free_Provider: 'FALSE',
        Tomba_Score: 91,
        Active_Score: 89,
        Final_Status: 'Active',
        Notes: 'Primary cargo contact',
      },
    ]);
  }
  XLSX.writeFile(wb, `AeroDesk_${LIST_LABELS[list]}_Results_Template.xlsx`);
}

export function downloadEmdsTemplate() {
  const wb = XLSX.utils.book_new();
  const today = getTodayISO();
  appendSheet(wb, 'EMDs_Template', [
    {
      'EMD Number': '214-4510928374',
      'Agent Code': '27-3 4512 1',
      Email: 'bsp@alfalahtravels.pk',
      'Agent Name': 'Al-Falah Travels & Tours',
      Airline: 'PK - PIA',
      'Reference / AWB': 'X7K9M2',
      Amount: 45000,
      Currency: 'PKR',
      'Issue Date': today,
      'Valid Until': '2027-02-28',
      Status: 'Active',
      Remarks: 'Residual value from reissue',
    },
  ]);
  XLSX.writeFile(wb, 'AeroDesk_EMDs_Import_Template.xlsx');
}

export interface ParsedSpreadsheet {
  sheetName: string;
  availableSheets: string[];
  headers: string[];
  rows: Record<string, unknown>[];
}

export async function parseSpreadsheetFile(
  file: File,
  preferredSheet?: string
): Promise<ParsedSpreadsheet> {
  const buffer = await file.arrayBuffer();
  const wb = XLSX.read(buffer, { type: 'array' });
  const sheetNames = wb.SheetNames;
  if (sheetNames.length === 0) throw new Error('Workbook contains no sheets.');

  let targetSheet = preferredSheet && sheetNames.includes(preferredSheet) ? preferredSheet : '';
  if (!targetSheet) {
    const resultsSheet = sheetNames.find((s) => s.trim().toLowerCase() === 'results');
    const nonSummary = sheetNames.find((s) => s.trim().toLowerCase() !== 'summary');
    targetSheet = resultsSheet || nonSummary || sheetNames[0];
  }

  const ws = wb.Sheets[targetSheet];
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: '' });
  const headers = rows.length > 0 ? Object.keys(rows[0]) : [];
  return {
    sheetName: targetSheet,
    availableSheets: sheetNames,
    headers,
    rows,
  };
}

/**
 * Auto-maps headers from BSP-PK (IATA), TAAP (Non-IATA), or ACAAP (Cargo) files,
 * including existing Cluster / Group No columns to preserve the running cluster system.
 */
export function autoMapRealFileColumns(
  headers: string[],
  list: AgentList
): Record<string, string> {
  const findHeader = (candidates: string[]): string => {
    for (const c of candidates) {
      const exact = headers.find((h) => h.trim().toLowerCase() === c.toLowerCase());
      if (exact) return exact;
    }
    for (const c of candidates) {
      const clean = c.toLowerCase().replace(/[^a-z0-9]/g, '');
      const fuzzy = headers.find(
        (h) => h.toLowerCase().replace(/[^a-z0-9]/g, '') === clean
      );
      if (fuzzy) return fuzzy;
    }
    return '';
  };

  const clusterHeader = findHeader([
    'Cluster',
    'Group No',
    'Group_No',
    'Group',
    'Cluster No',
    'Cluster_No',
    'Cluster Name',
    'BCC Group',
    'Batch',
    'Batch No',
  ]);

  if (list === 'IATA') {
    return {
      code: findHeader(['Code', 'IATA Code', 'Agent Code']),
      name: findHeader(['Name', 'Agency', 'Agent Name']),
      email: findHeader(['E-mail', 'Email', 'E-Mail']),
      phone: findHeader(['Phone', 'Telephone', 'Contact']),
      city: findHeader(['City']),
      cluster: clusterHeader,
      finalStatus: findHeader(['Final_Status', 'Final Status', 'Status']),
      notes: findHeader(['Notes', 'Note', 'Remarks']),
      registerDate: findHeader(['Register date', 'Register Date', 'Registered']),
      agentType: findHeader(['Type']),
      cash: findHeader(['Cash']),
      address1: findHeader(['Address 1', 'Address1', 'Address']),
      address2: findHeader(['Address 2', 'Address2']),
      emailStatus: findHeader(['Email_Status', 'Email Status']),
      bestEmailStatus: findHeader(['Best_Email_Status', 'Best Email Status']),
      mxValid: findHeader(['MX_Valid', 'MX Valid']),
      freeProvider: findHeader(['Free_Provider', 'Free Provider']),
      tombaScore: findHeader(['Tomba_Score', 'Tomba Score']),
      activeScore: findHeader(['Active_Score', 'Active Score']),
    };
  }

  if (list === 'NON_IATA') {
    return {
      sr: findHeader(['Sr', 'Sr.', 'Sr No', 'S.No']),
      name: findHeader(['Agency', 'Name', 'Agent Name']),
      contactPerson: findHeader(['Representative', 'Contact Person', 'Contact']),
      city: findHeader(['City']),
      zone: findHeader(['Zone']),
      agentType: findHeader(['Type']),
      phone: findHeader(['Phone', 'Mobile']),
      email: findHeader(['Email', 'E-mail']),
      cluster: clusterHeader,
      finalStatus: findHeader(['Final_Status', 'Final Status', 'Status']),
      notes: findHeader(['Notes', 'Note']),
      emailStatus: findHeader(['Email_Status']),
      bestEmailStatus: findHeader(['Best_Email_Status']),
      mxValid: findHeader(['MX_Valid']),
      freeProvider: findHeader(['Free_Provider']),
      tombaScore: findHeader(['Tomba_Score']),
      activeScore: findHeader(['Active_Score']),
    };
  }

  // CARGO (ACAAP)
  return {
    sr: findHeader(['Sr', 'Sr.', 'Sr No']),
    email: findHeader(['Email', 'E-mail']),
    name: findHeader(['Company', 'Name', 'Agency']),
    contactPerson: findHeader(['Representative', 'Contact Person']),
    designation: findHeader(['Designation']),
    memberClass: findHeader(['Class']),
    region: findHeader(['Region']),
    city: findHeader(['City']),
    phone: findHeader(['Phone']),
    cell: findHeader(['Cell', 'Mobile']),
    code: findHeader(['Member No', 'Member_No', 'Code']),
    cluster: clusterHeader,
    sourceNote: findHeader(['Note']),
    notes: findHeader(['Notes']),
    finalStatus: findHeader(['Final_Status', 'Final Status', 'Status']),
    emailStatus: findHeader(['Email_Status']),
    bestEmailStatus: findHeader(['Best_Email_Status']),
    mxValid: findHeader(['MX_Valid']),
    freeProvider: findHeader(['Free_Provider']),
    tombaScore: findHeader(['Tomba_Score']),
    activeScore: findHeader(['Active_Score']),
  };
}
