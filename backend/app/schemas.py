"""Request bodies. Numeric fields are typed loosely on purpose: quantities are validated by
the domain layer (unit-aware decimals) which returns the Thai error messages the UI shows."""
from __future__ import annotations

from typing import Any, Optional

from pydantic import BaseModel, ConfigDict

Num = Optional[Any]


class Body(BaseModel):
    model_config = ConfigDict(extra='ignore')

    def data(self) -> dict:
        """Only the fields the client actually sent (mirrors JS `undefined` semantics)."""
        return self.model_dump(exclude_unset=True)


class EquipmentIn(Body):
    requestId: Optional[str] = None
    name: Optional[str] = None
    categoryId: Optional[str] = None
    type: Optional[str] = None
    trackingType: Optional[str] = None
    allowBorrow: Optional[bool] = None
    unit: Optional[str] = None
    quantity: Num = None
    unitPrice: Num = None
    minimumStock: Num = None
    locationId: Optional[str] = None
    brand: Optional[str] = None
    model: Optional[str] = None
    condition: Optional[str] = None
    description: Optional[str] = None
    specification: Optional[str] = None
    note: Optional[str] = None
    reason: Optional[str] = None
    imageUrl: Optional[str] = None
    imageData: Optional[str] = None
    serialNumber: Optional[str] = None
    serialNumbers: Optional[list[str]] = None
    version: Num = None


class DeleteIn(Body):
    reason: Optional[str] = None
    version: Num = None


class ImportIn(Body):
    rows: list[dict]


class AssetIn(Body):
    equipmentId: str
    serialNumber: Optional[str] = None
    locationId: Optional[str] = None
    condition: Optional[str] = None
    note: Optional[str] = None


class BorrowIn(Body):
    requestId: Optional[str] = None
    equipmentId: str
    borrowerName: Optional[str] = None
    quantity: Num = None
    dueDate: Optional[str] = None
    locationId: Optional[str] = None
    beforeCondition: Optional[str] = None
    assetId: Optional[str] = None
    purpose: Optional[str] = None
    note: Optional[str] = None


class ReturnIn(Body):
    requestId: Optional[str] = None
    equipmentId: str
    quantity: Num = None
    condition: Optional[str] = None
    note: Optional[str] = None


class StockIn(Body):
    requestId: Optional[str] = None
    equipmentId: str
    quantity: Num = None
    personName: Optional[str] = None
    projectId: Optional[str] = None
    locationId: Optional[str] = None
    purpose: Optional[str] = None
    note: Optional[str] = None


class AdjustIn(Body):
    requestId: Optional[str] = None
    equipmentId: str
    newAvailable: Num = None
    delta: Num = None
    reason: Optional[str] = None


class AssignIn(Body):
    requestId: Optional[str] = None
    projectId: Optional[str] = None
    equipmentId: str
    quantity: Num = None
    responsiblePerson: Optional[str] = None
    locationId: Optional[str] = None
    assetId: Optional[str] = None
    note: Optional[str] = None


class ProjectReturnIn(Body):
    requestId: Optional[str] = None
    assignmentId: str
    quantity: Num = None
    condition: Optional[str] = None
    toLocationId: Optional[str] = None
    personName: Optional[str] = None
    note: Optional[str] = None


class TransferIn(Body):
    requestId: Optional[str] = None
    equipmentId: str
    assetId: Optional[str] = None
    assignmentId: Optional[str] = None
    projectId: Optional[str] = None
    fromLocationId: Optional[str] = None
    toLocationId: Optional[str] = None
    quantity: Num = None
    personName: Optional[str] = None
    note: Optional[str] = None


class ConditionIn(Body):
    requestId: Optional[str] = None
    equipmentId: str
    assetId: Optional[str] = None
    fromBucket: Optional[str] = None
    toBucket: Optional[str] = None
    dispose: Optional[bool] = None
    quantity: Num = None
    reason: Optional[str] = None
    note: Optional[str] = None


class StockTakeIn(Body):
    requestId: Optional[str] = None
    equipmentId: str
    countedQty: Num = None
    reason: Optional[str] = None


class DecisionIn(Body):
    approve: bool
    reason: Optional[str] = None


class ReverseIn(Body):
    reason: Optional[str] = None
    requestId: Optional[str] = None


class MasterDataIn(Body):
    kind: str
    id: Optional[str] = None
    name: Optional[str] = None
    legacyAliases: Optional[str] = None
    description: Optional[str] = None
    responsiblePerson: Optional[str] = None
    locationId: Optional[str] = None
    status: Optional[str] = None
    note: Optional[str] = None
    decimals: Num = None
    isActive: Optional[bool] = None


class UserIn(Body):
    userId: Optional[str] = None
    email: Optional[str] = None
    username: Optional[str] = None
    password: Optional[str] = None
    displayName: Optional[str] = None
    role: str
    isActive: Optional[bool] = None


class LoginIn(Body):
    username: str
    password: str


class SetupIn(Body):
    username: str
    password: str
    displayName: Optional[str] = None


class PasswordChangeIn(Body):
    currentPassword: str
    newPassword: str


class AuthModeIn(Body):
    mode: str


class GoogleLoginIn(Body):
    credential: str


class MigrateIn(Body):
    skipBackup: Optional[bool] = None


class ReconcileIn(Body):
    fix: bool = True
