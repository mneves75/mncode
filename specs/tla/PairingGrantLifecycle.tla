---- MODULE PairingGrantLifecycle ----
(*
 * Formal TLA+ specification of pairing grant & OpenConnect device trust lifecycle:
 *   - apps/server/src/auth/PairingGrantStore.ts
 *     (`issueOneTimeToken`, `approveConnectRequest`, `revoke`, `consume`,
 *      `revokeConnectDevice`, `revokeConnectDevicesExcept`)
 *   - apps/server/src/persistence/AuthPairingLinks.ts
 *   - apps/server/src/persistence/AuthConnectDevices.ts
 *
 * Models one-time connect-approval grants bound to a proof key thumbprint,
 * concurrent approval vs denial (`revoke`), single-use `consume`, expiry,
 * and `revokeConnectDevice` (revoking unspent links + removing device trust).
 *)
EXTENDS Naturals, FiniteSets

CONSTANTS MaxEpoch, MaxGrants

VARIABLES
  clock,
  nextGrant,
  grantStatus,
  grantExpiresAt,
  grantRequiresApproval,
  grantDenied,
  deviceTrusted,
  approvePhase,
  approveTarget,
  revokeDevicePhase,
  grantLockHeld

vars == <<
  clock, nextGrant, grantStatus, grantExpiresAt,
  grantRequiresApproval, grantDenied, deviceTrusted,
  approvePhase, approveTarget, revokeDevicePhase, grantLockHeld
>>

GrantIds == 1..MaxGrants
GrantStatuses == {"unused", "active", "consumed", "revoked"}

Init ==
  /\ clock = 1
  /\ nextGrant = 0
  /\ grantStatus = [g \in GrantIds |-> "unused"]
  /\ grantExpiresAt = [g \in GrantIds |-> 0]
  /\ grantRequiresApproval = [g \in GrantIds |-> FALSE]
  /\ grantDenied = [g \in GrantIds |-> FALSE]
  /\ deviceTrusted = FALSE
  /\ approvePhase = "idle"
  /\ approveTarget = 0
  /\ revokeDevicePhase = "idle"
  /\ grantLockHeld = FALSE

ClockTick ==
  /\ clock < MaxEpoch
  /\ clock' = clock + 1
  /\ UNCHANGED <<
       nextGrant, grantStatus, grantExpiresAt,
       grantRequiresApproval, grantDenied, deviceTrusted,
       approvePhase, approveTarget, revokeDevicePhase, grantLockHeld
     >>

\* Issue a connect-approval bound one-time grant (serialized under grantLock).
IssueConnectGrant ==
  /\ ~grantLockHeld
  /\ nextGrant < MaxGrants
  /\ LET g == nextGrant + 1
     IN /\ nextGrant' = g
        /\ grantStatus' = [grantStatus EXCEPT ![g] = "active"]
        /\ grantExpiresAt' = [grantExpiresAt EXCEPT ![g] = clock + 1]
        /\ grantRequiresApproval' = [grantRequiresApproval EXCEPT ![g] = TRUE]
        /\ grantDenied' = [grantDenied EXCEPT ![g] = FALSE]
  /\ UNCHANGED <<
       clock, deviceTrusted,
       approvePhase, approveTarget, revokeDevicePhase, grantLockHeld
     >>

\* Approve phase 1 (acquires grantLock): verify active request not revoked/consumed/expired.
ApproveBegin(g) ==
  /\ ~grantLockHeld
  /\ approvePhase = "idle"
  /\ revokeDevicePhase = "idle"
  /\ grantStatus[g] = "active"
  /\ grantRequiresApproval[g]
  /\ grantExpiresAt[g] > clock
  /\ grantLockHeld' = TRUE
  /\ approvePhase' = "checked"
  /\ approveTarget' = g
  /\ UNCHANGED <<
       clock, nextGrant, grantStatus, grantExpiresAt,
       grantRequiresApproval, grantDenied, deviceTrusted, revokeDevicePhase
     >>

\* Approve phase 2 (releases grantLock): trust device key in auth_connect_devices.
ApproveCommit ==
  /\ approvePhase = "checked"
  /\ approveTarget \in GrantIds
  /\ deviceTrusted' = TRUE
  /\ approvePhase' = "idle"
  /\ approveTarget' = 0
  /\ grantLockHeld' = FALSE
  /\ UNCHANGED <<
       clock, nextGrant, grantStatus, grantExpiresAt,
       grantRequiresApproval, grantDenied, revokeDevicePhase
     >>

\* Revoke / deny a grant (serialized under grantLock; fails if device already trusted).
RevokeGrant(g) ==
  /\ ~grantLockHeld
  /\ grantStatus[g] = "active"
  /\ ~(grantRequiresApproval[g] /\ deviceTrusted)
  /\ grantStatus' = [grantStatus EXCEPT ![g] = "revoked"]
  /\ grantDenied' = [grantDenied EXCEPT ![g] = grantRequiresApproval[g]]
  /\ UNCHANGED <<
       clock, nextGrant, grantExpiresAt, grantRequiresApproval,
       deviceTrusted, approvePhase, approveTarget, revokeDevicePhase, grantLockHeld
     >>

\* Consume an active, unexpired grant once device is trusted (serialized under grantLock).
ConsumeGrant(g) ==
  /\ ~grantLockHeld
  /\ grantStatus[g] = "active"
  /\ grantExpiresAt[g] > clock
  /\ (~grantRequiresApproval[g] \/ deviceTrusted)
  /\ grantStatus' = [grantStatus EXCEPT ![g] = "consumed"]
  /\ UNCHANGED <<
       clock, nextGrant, grantExpiresAt, grantRequiresApproval,
       grantDenied, deviceTrusted, approvePhase, approveTarget, revokeDevicePhase, grantLockHeld
     >>

\* RevokeConnectDevice phase 1 (acquires grantLock): revoke all unspent grants.
RevokeDeviceBegin ==
  /\ ~grantLockHeld
  /\ revokeDevicePhase = "idle"
  /\ approvePhase = "idle"
  /\ grantLockHeld' = TRUE
  /\ revokeDevicePhase' = "revoked_links"
  /\ grantStatus' = [g \in GrantIds |->
       IF grantStatus[g] = "active" THEN "revoked" ELSE grantStatus[g]]
  /\ UNCHANGED <<
       clock, nextGrant, grantExpiresAt, grantRequiresApproval,
       grantDenied, deviceTrusted, approvePhase, approveTarget
     >>

\* RevokeConnectDevice phase 2 (releases grantLock): remove device from auth_connect_devices.
RevokeDeviceCommit ==
  /\ revokeDevicePhase = "revoked_links"
  /\ deviceTrusted' = FALSE
  /\ revokeDevicePhase' = "idle"
  /\ grantLockHeld' = FALSE
  /\ UNCHANGED <<
       clock, nextGrant, grantStatus, grantExpiresAt,
       grantRequiresApproval, grantDenied, approvePhase, approveTarget
     >>

DoneStutter ==
  /\ ~grantLockHeld
  /\ nextGrant = MaxGrants
  /\ \A g \in GrantIds : grantStatus[g] \in {"consumed", "revoked"} \/ grantExpiresAt[g] <= clock
  /\ UNCHANGED vars

Next ==
  \/ ClockTick
  \/ IssueConnectGrant
  \/ \E g \in GrantIds : ApproveBegin(g) \/ RevokeGrant(g) \/ ConsumeGrant(g)
  \/ ApproveCommit
  \/ RevokeDeviceBegin
  \/ RevokeDeviceCommit
  \/ DoneStutter

Spec ==
  /\ Init
  /\ [][Next]_vars
  /\ WF_vars(ApproveCommit)
  /\ WF_vars(RevokeDeviceCommit)

TypeOK ==
  /\ clock \in 1..MaxEpoch
  /\ nextGrant \in 0..MaxGrants
  /\ grantStatus \in [GrantIds -> GrantStatuses]
  /\ grantExpiresAt \in [GrantIds -> 0..(MaxEpoch + 1)]
  /\ grantRequiresApproval \in [GrantIds -> BOOLEAN]
  /\ grantDenied \in [GrantIds -> BOOLEAN]
  /\ deviceTrusted \in BOOLEAN
  /\ approvePhase \in {"idle", "checked"}
  /\ approveTarget \in (GrantIds \cup {0})
  /\ revokeDevicePhase \in {"idle", "revoked_links"}
  /\ grantLockHeld \in BOOLEAN

\* Denied connect approval request must never co-exist with device becoming trusted via that denial.
DeniedRequestNotTrusted ==
  \A g \in GrantIds :
    grantDenied[g] => (grantStatus[g] = "revoked" /\ (approveTarget /= g))

\* Revoking the device never leaves active unspent grants behind while device trust is cleared.
RevokeDeviceLeavesNoActiveGrants ==
  (revokeDevicePhase = "revoked_links") => (\A g \in GrantIds : grantStatus[g] /= "active")

\* Consumed or revoked grants are terminal.
GrantTerminalAbsorbing ==
  [][\A g \in GrantIds :
    grantStatus[g] \in {"consumed", "revoked"} => grantStatus'[g] = grantStatus[g]]_vars

InFlightDrains ==
  /\ (approvePhase /= "idle") ~> (approvePhase = "idle")
  /\ (revokeDevicePhase /= "idle") ~> (revokeDevicePhase = "idle")

====
