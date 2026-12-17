// Shapes returned by the FastAPI backend (see backend/app/services).
export type Loan = {
  id: string
  name: string
  date: string
  dueDate?: string
  duration?: string
  purpose?: string
  locationName?: string
  beforeCondition?: string
  isOverdue?: boolean
  outstandingQuantity: number
  borrowedQuantity: number
}

export type Assignment = {
  assignmentId: string
  projectId: string
  projectName: string
  remainingQuantity: number
  responsiblePerson: string
  locationId?: string
  locationName?: string
  assignedAt?: string
}

export type AssetInstance = {
  assetId: string
  serialNumber?: string
  condition: string
  locationId?: string
  locationName?: string
  note?: string
}

export type Equipment = {
  id: string
  version: number
  name: string
  categoryId: string
  categoryName: string
  trackingType: 'Borrowable' | 'Consumable' | 'Asset'
  allowBorrow: boolean
  unit: string
  unitDecimals: number
  unitPrice: number
  minimumStock: number
  locationId: string
  locationName?: string
  brand?: string
  model?: string
  condition?: string
  description?: string
  specification?: string
  note?: string
  imageSrc?: string
  updatedAt?: string
  isActive: boolean
  isLowStock: boolean
  isOutOfStock: boolean
  isOverdue: boolean
  available: number
  borrowed: number
  inUse: number
  damaged: number
  repair: number
  lost: number
  retired: number
  totalBook: number
  received: number
  consumed: number
  stockValue: number
  totalValue: number
  statusBadges: string[]
  loans: Loan[]
  assignments: Assignment[]
  assets: AssetInstance[]
}

export type Category = { id: string; name: string; legacyAliases?: string; isActive: boolean }
export type Location = { id: string; name: string; description?: string; isActive: boolean }
export type Project = { id: string; name: string; responsiblePerson?: string; locationId?: string; status: string }
export type Unit = { name: string; decimals: number }

export type MasterData = {
  categories: Category[]
  locations: Location[]
  projects: Project[]
  units: Unit[]
  conditions: string[]
}

export type Dashboard = {
  kpis: Record<string, number>
  unitSummaries: any[]
  statsSeries: { period: string; RECEIVE: number; ISSUE: number; BORROW: number; RETURN: number }[]
  activeBorrowers: any[]
  lowStockItems: any[]
  consumableSummary: any[]
}

export type User = { userId?: string; email?: string; username?: string; displayName?: string; role: string; isLinkUser?: boolean }
export type SyncState = { pending: number; synced: boolean; lastError: string; backend: string; lastSyncAt?: string }

export type InvFilters = {
  search: string
  categoryId: string
  trackingType: string
  status: string
  locationId: string
  projectId: string
  borrower: string
  lowOnly: boolean
}

export const blankInvFilters = (): InvFilters => ({
  search: '',
  categoryId: '',
  trackingType: '',
  status: 'all',
  locationId: '',
  projectId: '',
  borrower: '',
  lowOnly: false
})
