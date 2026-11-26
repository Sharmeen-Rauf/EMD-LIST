export type AgentList = 'IATA' | 'NON_IATA' | 'CARGO';
export type ListFilter = AgentList | 'ALL';
export type RecipientPool = 'PASSENGER' | 'CARGO';
export type PoolFilter = RecipientPool | 'ALL';
export type PostChannel = RecipientPool;
export type UserRole = 'admin' | 'staff' | 'boss';
export type UserDesk = 'PASSENGER' | 'CARGO' | 'BOTH';
export type DeskFilter = 'ALL' | 'PASSENGER' | 'CARGO';

export type FinalStatus = 'Active' | 'Doubtful' | 'Dead' | 'No Email';
export type AgentStatus = 'Active' | 'Inactive';
export type EmdStatus = 'Active' | 'Used' | 'Expired' | 'Refunded' | 'Cancelled';
export type EmdFlag = 'OK' | 'Expiring Soon' | 'Expired' | 'Duplicate';
export type PostStatus = 'Sent' | 'Sending' | 'Pending';
export type DeliveryMethod = 'EMAIL' | 'WHATSAPP' | 'MANUAL';
export type ClusterStrategy = 'fixed' | 'city';

export const AGENT_LISTS: AgentList[] = ['IATA', 'NON_IATA', 'CARGO'];
export const RECIPIENT_POOLS: RecipientPool[] = ['PASSENGER', 'CARGO'];

export const LIST_LABELS: Record<AgentList, string> = {
  IATA: 'IATA',
  NON_IATA: 'Non-IATA',
  CARGO: 'Cargo',
};

export const POOL_LABELS: Record<RecipientPool, string> = {
  PASSENGER: 'Passenger Pool (IATA + Non-IATA)',
  CARGO: 'Cargo Pool',
};

export const POOL_SHORT_LABELS: Record<RecipientPool, string> = {
  PASSENGER: 'Passenger',
  CARGO: 'Cargo',
};

export const CHANNEL_LABELS: Record<PostChannel, string> = {
  PASSENGER: 'Passenger Post',
  CARGO: 'Cargo Post',
};

export const ROLE_LABELS: Record<UserRole, string> = {
  admin: 'Admin',
  staff: 'Staff',
  boss: 'Boss (Read-Only)',
};

export const DESK_LABELS: Record<UserDesk, string> = {
  PASSENGER: 'Passenger Desk',
  CARGO: 'Cargo Desk',
  BOTH: 'Both Desks',
};

export function canRoleDeskPostToChannel(
  role: UserRole | null | undefined,
  desk: UserDesk | null | undefined,
  channel: PostChannel
): boolean {
  if (!role || role === 'boss') return false;
  if (role === 'admin') return true;
  if (!desk || desk === 'BOTH') return true;
  return desk === channel;
}

export function getDefaultChannelForDesk(desk: UserDesk | null | undefined): PostChannel {
  return desk === 'CARGO' ? 'CARGO' : 'PASSENGER';
}

export function getPoolForList(list: AgentList): RecipientPool {
  return list === 'CARGO' ? 'CARGO' : 'PASSENGER';
}

export function getChannelForList(list: AgentList): PostChannel {
  return getPoolForList(list);
}

export function isListAllowedInChannel(list: AgentList, channel: PostChannel): boolean {
  return getPoolForList(list) === channel;
}

export function isPoolAllowedInChannel(pool: RecipientPool, channel: PostChannel): boolean {
  return pool === channel;
}

export function isArchivedStatus(finalStatus: FinalStatus): boolean {
  return finalStatus === 'Dead' || finalStatus === 'No Email';
}

export interface UserProfile {
  id: string;
  fullName: string;
  role: UserRole;
  desk: UserDesk | null;
  createdAt: string;
}

export interface Airline {
  id: string;
  name: string;
  code: string;
  brandColor: string;
  logoUrl: string;
  isDefaultForDesk: PostChannel | null;
  createdAt?: string;
}

export interface DeskScoreboardCard {
  desk: PostChannel;
  deskTitle: string;
  operatorNames: string[];
  operatorLabel: string;
  postsToday: number;
  deliveriesSent: number;
  deliveriesTotal: number;
  clustersPending: number;
  clustersTotal: number;
  lastActivityAt: string | null;
  airlineMixLabel: string;
  airlineCounts: Array<{ name: string; code: string; color: string; count: number }>;
  completionPct: number;
  statusColor: 'emerald' | 'amber' | 'rose';
}

export interface AirlineAnalyticsRow {
  airlineId: string;
  airlineName: string;
  airlineCode: string;
  brandColor: string;
  logoUrl: string;
  posts7d: number;
  posts30d: number;
  deliveriesSent7d: number;
  deliveriesSent30d: number;
  deliveriesTotal30d: number;
  clustersReached: string[];
}

export interface AgentContact {
  id: string;
  agentId?: string;
  list?: AgentList;
  pool?: RecipientPool;
  clusterId?: string | null;
  clusterName?: string;
  sourceClusterName?: string;
  name: string;
  designation?: string;
  email: string;
  phone: string;
  cell?: string;
  isPrimary?: boolean;
  finalStatus: FinalStatus;
  emailStatus?: string;
  bestEmailStatus?: string;
  tombaScore?: string;
  activeScore?: string;
  note?: string;
}

export interface AgentMeta {
  registerDate?: string;
  agentType?: string;
  cash?: string;
  address1?: string;
  address2?: string;
  zone?: string;
  memberClass?: string;
  region?: string;
  designation?: string;
  cell?: string;
  emailStatus?: string;
  bestEmailStatus?: string;
  mxValid?: string;
  freeProvider?: string;
  tombaScore?: string;
  activeScore?: string;
  sourceNote?: string;
}

export interface Agent {
  id: string;
  name: string;
  code: string;
  list: AgentList;
  pool?: RecipientPool;
  companyGroupKey?: string | null;
  city: string;
  contactPerson: string;
  phone: string;
  email: string;
  contacts: AgentContact[];
  clusterId: string | null;
  clusterName?: string;
  clusterNames?: string[];
  finalStatus: FinalStatus;
  status: AgentStatus;
  notes: string;
  meta?: AgentMeta;
  updatedAt?: string;
  updatedBy?: string | null;
}

export interface Cluster {
  id: string;
  name: string;
  pool: RecipientPool;
  city: string;
  sizeLimit: number;
  whatsappRef: string;
  emails: string[];
  ownerId?: string | null;
  owner: string;
  createdAt: string;
}

export interface ClusterStat {
  id: string;
  pool: RecipientPool;
  name: string;
  city: string;
  sizeLimit: number;
  whatsappRef: string;
  ownerId: string | null;
  ownerName: string;
  createdAt: string;
  channel: PostChannel;
  emailCount: number;
  iataCount: number;
  nonIataCount: number;
  cargoCount: number;
  doubtfulCount: number;
  deadCount: number;
  agentCount: number;
  activeRecipients: number;
  freeSlots: number;
  isFull: boolean;
  activeEmds: number;
  expiringEmds: number;
  expiredEmds: number;
  usedEmds: number;
  refundedEmds: number;
  cancelledEmds: number;
  postsTotalToday: number;
  postsSentToday: number;
  postsPendingToday: number;
  todayStatus: PostStatus;
  todaySentAt: string | null;
  todaySentBy: string | null;
  todayDeliveryMethod?: DeliveryMethod | null;
}

export interface ClusterRecipientRow {
  contactId: string;
  agentId: string;
  agentName: string;
  agentCode: string;
  list: AgentList;
  pool: RecipientPool;
  city: string;
  contactPerson: string;
  designation: string;
  email: string;
  phone: string;
  finalStatus: FinalStatus;
  clusterId: string | null;
  clusterName: string;
  sourceClusterName?: string;
}

export interface ClusterChangeHistoryEntry {
  id: string;
  contactId: string | null;
  agentId: string | null;
  email: string;
  list: AgentList;
  pool: RecipientPool;
  oldClusterId: string | null;
  oldClusterName: string;
  newClusterId: string | null;
  newClusterName: string;
  reason: string;
  changedBy: string | null;
  changedByName: string;
  changedAt: string;
}

export interface EmdHistoryEntry {
  id: string;
  emdId: string;
  timestamp: string;
  actor: string;
  fromStatus: EmdStatus | null;
  toStatus: EmdStatus;
  note?: string;
}

export interface Emd {
  id: string;
  number: string;
  agentId: string;
  list: AgentList;
  clusterId: string | null;
  airline: string;
  reference: string;
  amount: number;
  currency: string;
  issueDate: string;
  validUntil: string;
  status: EmdStatus;
  remarks: string;
  createdAt?: string;
  updatedAt: string;
  updatedByName?: string;
  history: EmdHistoryEntry[];
}

export interface ComputedEmd extends Emd {
  agentName: string;
  agentCode: string;
  clusterName: string;
  daysLeft: number;
  flag: EmdFlag;
  isDuplicate: boolean;
}

export interface PostAsset {
  id: string;
  batchId: string;
  storagePath: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sortOrder: number;
  signedUrl?: string;
  createdAt: string;
}

export interface PostBatch {
  id: string;
  date: string;
  channel: PostChannel;
  airlineId: string | null;
  airlineName: string;
  airlineCode: string;
  airlineColor: string;
  airlineLogoUrl?: string;
  campaign: string;
  title: string;
  caption: string;
  text: string;
  sortOrder: number;
  scheduledTime: string;
  isCancelled: boolean;
  cancelledAt?: string | null;
  createdBy: string | null;
  createdByName?: string;
  ownerDesk?: UserDesk | null;
  createdAt: string;
  assets: PostAsset[];
  deliveries?: PostDelivery[];
  sentCount?: number;
  sendingCount?: number;
  pendingCount?: number;
  totalClusters?: number;
}

export interface MatrixCell {
  postId: string;
  postDate: string;
  postTitle: string;
  campaign?: string;
  postChannel: PostChannel;
  airlineId?: string | null;
  airlineName?: string;
  airlineCode?: string;
  airlineColor?: string;
  airlineLogoUrl?: string;
  createdBy?: string | null;
  createdByName?: string;
  ownerDesk?: UserDesk | null;
  scheduledTime: string;
  sortOrder: number;
  clusterId: string;
  clusterName: string;
  clusterPool: RecipientPool;
  applicable: boolean;
  deliveryId: string | null;
  status: PostStatus | 'NA';
  deliveryMethod: DeliveryMethod;
  recipientsCount: number;
  excludedDead: number;
  excludedDoubtful: number;
  sentAt: string | null;
  sentBy: string | null;
  sentByName: string | null;
}

export interface DailyDeliveryStat {
  postDate: string;
  postsCount: number;
  paxPosts: number;
  cargoPosts: number;
  deliveriesSent: number;
  deliveriesTotal: number;
  completionPct: number;
  finishedAt: string | null;
}

export interface StaffPerformanceRow {
  postDate: string;
  sentBy: string | null;
  staffName: string;
  deliveriesSent: number;
  firstSentAt: string | null;
  lastSentAt: string | null;
}

export interface HourlyDeliveryPoint {
  hourOfDay: number;
  label: string;
  deliveriesSent: number;
}

export interface PostDelivery {
  id: string;
  batchId: string;
  date: string;
  channel: PostChannel;
  clusterId: string;
  clusterName: string;
  pool: RecipientPool;
  text: string;
  status: PostStatus;
  deliveryMethod: DeliveryMethod;
  recipientsCount: number;
  excludedDead: number;
  excludedDoubtful: number;
  sentAt: string | null;
  sentBy: string | null;
}

export interface RepostDraft {
  channel: PostChannel;
  airlineId?: string | null;
  campaign?: string;
  title: string;
  caption: string;
  assets: PostAsset[];
}

export interface EmdFinderResultCard {
  agent: Agent;
  matchedEmdNumber?: string;
  emds: ComputedEmd[];
  lastClusterPost: {
    date: string;
    channel: PostChannel;
    clusterName: string;
    caption: string;
    sentAt: string | null;
    sentBy: string | null;
  } | null;
}

export interface DailyUpdateRecord {
  id: string;
  updateDate: string;
  list: AgentList;
  updatedBy: string | null;
  updatedByName: string;
  emdsChecked: number;
  emdsChanged: number;
  note: string;
  createdAt: string;
}

export interface DailySnapshot {
  snapshotDate: string;
  list: AgentList;
  activeAgents: number;
  clusters: number;
  activeEmds: number;
  expiring7d: number;
  expired: number;
  used: number;
  refunded: number;
  cancelled: number;
  postsSent: number;
  postsPending: number;
}

export interface ActivityLogItem {
  id: string;
  at: string;
  userId: string | null;
  userName: string;
  action: string;
  entityType: string;
  entityId: string | null;
  summary: string;
}

export interface DashboardListSummary {
  list: AgentList;
  activeAgents: number;
  activeContacts: number;
  doubtfulAgents: number;
  archivedAgents: number;
  unassignedActive: number;
  totalClusters: number;
  activeEmds: number;
  expiring7d: number;
  expiredEmds: number;
  expiredStillActive: number;
  usedEmds: number;
  refundedEmds: number;
  cancelledEmds: number;
}

export interface DashboardPoolSummary {
  pool: RecipientPool;
  totalEmails: number;
  iataEmails: number;
  nonIataEmails: number;
  cargoEmails: number;
  unassignedEmails: number;
  totalClusters: number;
  sentToday: number;
  pendingToday: number;
  fullClusters: number;
}

export interface ChangeTodayItem {
  changeType: 'ADDED' | 'STATUS_CHANGE' | 'EXPIRING_TODAY';
  list: AgentList;
  transitionLabel: string;
  count: number;
}

export interface CrossListDuplicate {
  email: string;
  lists: AgentList[];
  agentIds: string[];
  listCount: number;
}

export interface PostTemplate {
  id: string;
  name: string;
  category: 'Daily Active EMD List' | 'Notice' | 'Alert' | 'Reminder';
  body: string;
}

export interface OverlapStats {
  passengerDuplicatesMerged: number;
  nonIataRawActive: number;
  nonIataResolvedToIata: number;
  cargoOverlapResolved: number;
  lastResolvedAt: string | null;
}

export interface AppSettings {
  id: 'singleton';
  clusterSizeByPool: Record<RecipientPool, number>;
  namingPatternByPool: Record<RecipientPool, string>;
  smallCityThreshold: number;
  expiryWarnDays: number;
  templates: PostTemplate[];
  overlapStats: OverlapStats;
}

export type NavSection =
  | 'dashboard'
  | 'daily-emd-update'
  | 'clusters'
  | 'agents'
  | 'emds'
  | 'daily-post'
  | 'post-history'
  | 'import-export'
  | 'settings';

export interface DrilldownFilter {
  city?: string;
  clusterId?: string;
  unassignedOnly?: boolean;
  statusView?: 'Active' | 'Doubtful' | 'Archived' | 'All';
  emdStatus?: EmdStatus | 'All';
  emdFlag?: EmdFlag | 'All';
  expiredStillActive?: boolean;
  postStatus?: PostStatus | 'All';
  channel?: PostChannel;
  pool?: PoolFilter;
  list?: ListFilter;
  search?: string;
  openAgentId?: string;
  openClusterId?: string;
  crossListDupOnly?: boolean;
}
