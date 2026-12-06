---- MODULE PeerLinkLifecycle ----
(*
 * Formal TLA+ specification of PeerLinks secret + SQLite row lifecycle:
 *   - apps/server/src/peer/PeerLinks.ts (`linkWith`, `unlink`, `resolve`)
 *   - apps/server/src/auth/ServerSecretStore.ts (`set`, `get`, `remove`)
 *
 * Models two concurrent workers (`w1`, `w2`) performing `link` (allocate secret ->
 * read previous row -> upsert SQLite row -> remove previous secret) and `unlink`
 * (delete SQLite row -> read & remove secret), serialized by a per-environment lock.
 *)
EXTENDS Naturals, FiniteSets

CONSTANTS Workers, Secrets

VARIABLES
  rowSecret,
  secretExists,
  workerPhase,
  workerSecret,
  workerPrevSecret,
  envLockOwner

vars == <<rowSecret, secretExists, workerPhase, workerSecret, workerPrevSecret, envLockOwner>>

SecretOrNone == Secrets \cup {"none"}
WorkerOrNone == Workers \cup {"none"}
Phases == {"idle", "linking_secret_written", "linking_row_upserted", "unlinking_row_deleted"}

Init ==
  /\ rowSecret = "none"
  /\ secretExists = [s \in Secrets |-> FALSE]
  /\ workerPhase = [w \in Workers |-> "idle"]
  /\ workerSecret = [w \in Workers |-> "none"]
  /\ workerPrevSecret = [w \in Workers |-> "none"]
  /\ envLockOwner = "none"

\* Link phase 1 (under per-environment lock): allocate fresh unused secret and persist it in secret store.
LinkBegin(w, s) ==
  /\ envLockOwner = "none"
  /\ workerPhase[w] = "idle"
  /\ ~secretExists[s]
  /\ envLockOwner' = w
  /\ secretExists' = [secretExists EXCEPT ![s] = TRUE]
  /\ workerPhase' = [workerPhase EXCEPT ![w] = "linking_secret_written"]
  /\ workerSecret' = [workerSecret EXCEPT ![w] = s]
  /\ workerPrevSecret' = [workerPrevSecret EXCEPT ![w] = rowSecret]
  /\ UNCHANGED rowSecret

\* Link phase 2: upsert peer_environment_links row to point at workerSecret[w].
LinkUpsertRow(w) ==
  /\ envLockOwner = w
  /\ workerPhase[w] = "linking_secret_written"
  /\ rowSecret' = workerSecret[w]
  /\ workerPhase' = [workerPhase EXCEPT ![w] = "linking_row_upserted"]
  /\ UNCHANGED <<secretExists, workerSecret, workerPrevSecret, envLockOwner>>

\* Link phase 3 (releases lock): remove previous secret if distinct from new secret.
LinkFinish(w) ==
  /\ envLockOwner = w
  /\ workerPhase[w] = "linking_row_upserted"
  /\ secretExists' = IF workerPrevSecret[w] /= "none" /\ workerPrevSecret[w] /= workerSecret[w]
                     THEN [secretExists EXCEPT ![workerPrevSecret[w]] = FALSE]
                     ELSE secretExists
  /\ workerPhase' = [workerPhase EXCEPT ![w] = "idle"]
  /\ workerSecret' = [workerSecret EXCEPT ![w] = "none"]
  /\ workerPrevSecret' = [workerPrevSecret EXCEPT ![w] = "none"]
  /\ envLockOwner' = "none"
  /\ UNCHANGED rowSecret

\* Unlink phase 1 (under per-environment lock): delete row and capture secret_name.
UnlinkBegin(w) ==
  /\ envLockOwner = "none"
  /\ workerPhase[w] = "idle"
  /\ rowSecret /= "none"
  /\ envLockOwner' = w
  /\ workerSecret' = [workerSecret EXCEPT ![w] = rowSecret]
  /\ rowSecret' = "none"
  /\ workerPhase' = [workerPhase EXCEPT ![w] = "unlinking_row_deleted"]
  /\ UNCHANGED <<secretExists, workerPrevSecret>>

\* Unlink phase 2 (releases lock): remove captured secret from ServerSecretStore.
UnlinkFinish(w) ==
  /\ envLockOwner = w
  /\ workerPhase[w] = "unlinking_row_deleted"
  /\ secretExists' = [secretExists EXCEPT ![workerSecret[w]] = FALSE]
  /\ workerPhase' = [workerPhase EXCEPT ![w] = "idle"]
  /\ workerSecret' = [workerSecret EXCEPT ![w] = "none"]
  /\ envLockOwner' = "none"
  /\ UNCHANGED <<rowSecret, workerPrevSecret>>

IdleStutter ==
  /\ envLockOwner = "none"
  /\ UNCHANGED vars

Next ==
  \/ \E w \in Workers, s \in Secrets : LinkBegin(w, s)
  \/ \E w \in Workers : LinkUpsertRow(w) \/ LinkFinish(w) \/ UnlinkBegin(w) \/ UnlinkFinish(w)
  \/ IdleStutter

Spec ==
  /\ Init
  /\ [][Next]_vars
  /\ \A w \in Workers : WF_vars(LinkUpsertRow(w) \/ LinkFinish(w) \/ UnlinkFinish(w))

TypeOK ==
  /\ rowSecret \in SecretOrNone
  /\ secretExists \in [Secrets -> BOOLEAN]
  /\ workerPhase \in [Workers -> Phases]
  /\ workerSecret \in [Workers -> SecretOrNone]
  /\ workerPrevSecret \in [Workers -> SecretOrNone]
  /\ envLockOwner \in WorkerOrNone

\* Whenever a row exists in SQLite, its named secret must exist in ServerSecretStore.
NoDanglingSecretRef ==
  rowSecret /= "none" => secretExists[rowSecret]

\* When no link/unlink mutation is in flight, every stored secret is named by the active row (zero leaks).
NoOrphanedSecret ==
  (envLockOwner = "none") =>
    \A s \in Secrets : secretExists[s] <=> (s = rowSecret)

InFlightMutatorDrains ==
  (envLockOwner /= "none") ~> (envLockOwner = "none")

====
