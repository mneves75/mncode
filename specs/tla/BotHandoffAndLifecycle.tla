---- MODULE BotHandoffAndLifecycle ----
(*
 * Formal TLA+ specification of bot lifecycle + handoff DAG + deletion cascade:
 *   - apps/server/src/bots/BotStateMachines.ts
 *     (`transitionBotLifecycle`, `transitionBotHandoff`, `validateHandoffCreation`)
 *   - apps/server/src/bots/BotHandoffService.ts (`create`, `start`, `complete`, `fail`, `cancel`)
 *   - apps/server/src/bots/BotService.ts (`update` archive/restore, `delete` cascade)
 *   - apps/server/src/persistence/Migrations/Mncode002_Bots.ts (`ON DELETE CASCADE`)
 *)
EXTENDS Naturals, FiniteSets

CONSTANTS Bots, Slots, MaxDepth

VARIABLES
  botLifecycle,
  botSchedules,
  handoffs,
  creatingSlot

vars == <<botLifecycle, botSchedules, handoffs, creatingSlot>>

HandoffStatuses == {"unused", "pending", "working", "completed", "failed", "cancelled"}
ActiveHandoffStatuses == {"pending", "working"}
TerminalHandoffStatuses == {"completed", "failed", "cancelled"}
BotStatuses == {"active", "archived", "deleted"}

EmptyHandoff == [status |-> "unused", fromBot |-> "b1", toBot |-> "b1", depth |-> 0]

ActiveEdge(u, v) ==
  \E s \in Slots :
    /\ handoffs[s].status \in ActiveHandoffStatuses
    /\ handoffs[s].fromBot = u
    /\ handoffs[s].toBot = v

\* Directed reachability over active handoffs for |Bots| = 3.
Reachable(u, v) ==
  \/ ActiveEdge(u, v)
  \/ (\E w \in Bots : ActiveEdge(u, w) /\ ActiveEdge(w, v))
  \/ (\E w1, w2 \in Bots : ActiveEdge(u, w1) /\ ActiveEdge(w1, w2) /\ ActiveEdge(w2, v))

Init ==
  /\ botLifecycle = [b \in Bots |-> "active"]
  /\ botSchedules = [b \in Bots |-> 0]
  /\ handoffs = [s \in Slots |-> EmptyHandoff]
  /\ creatingSlot = 0

LinkSchedule(b) ==
  /\ botLifecycle[b] = "active"
  /\ botSchedules[b] < 1
  /\ botSchedules' = [botSchedules EXCEPT ![b] = @ + 1]
  /\ UNCHANGED <<botLifecycle, handoffs, creatingSlot>>

UnlinkSchedule(b) ==
  /\ botSchedules[b] > 0
  /\ botSchedules' = [botSchedules EXCEPT ![b] = @ - 1]
  /\ UNCHANGED <<botLifecycle, handoffs, creatingSlot>>

ArchiveBot(b) ==
  /\ creatingSlot = 0
  /\ botLifecycle[b] = "active"
  /\ botLifecycle' = [botLifecycle EXCEPT ![b] = "archived"]
  /\ UNCHANGED <<botSchedules, handoffs, creatingSlot>>

RestoreBot(b) ==
  /\ creatingSlot = 0
  /\ botLifecycle[b] = "archived"
  /\ botLifecycle' = [botLifecycle EXCEPT ![b] = "active"]
  /\ UNCHANGED <<botSchedules, handoffs, creatingSlot>>

\* Models BotService.delete: holds BotService.writeLock (serialized against BotHandoffService.create),
\* deletes linked scheduled tasks, and cascades bot_handoffs.
DeleteBot(b) ==
  /\ creatingSlot = 0
  /\ botLifecycle[b] /= "deleted"
  /\ botLifecycle' = [botLifecycle EXCEPT ![b] = "deleted"]
  /\ botSchedules' = [botSchedules EXCEPT ![b] = 0]
  /\ handoffs' = [s \in Slots |->
       IF handoffs[s].status /= "unused" /\ (handoffs[s].fromBot = b \/ handoffs[s].toBot = b)
       THEN EmptyHandoff
       ELSE handoffs[s]]
  /\ UNCHANGED creatingSlot

\* Models BotHandoffService.create phase 1 (under BotService.writeLock): validate + insert pending.
CreateHandoffBegin(s, fromB, toB, d) ==
  /\ creatingSlot = 0
  /\ handoffs[s].status = "unused"
  /\ \A prev \in Slots : prev < s => handoffs[prev].status /= "unused"
  /\ botLifecycle[fromB] = "active"
  /\ botLifecycle[toB] = "active"
  /\ fromB /= toB
  /\ d \in {1, MaxDepth}
  /\ ~Reachable(toB, fromB)
  /\ handoffs' = [handoffs EXCEPT ![s] = [status |-> "pending", fromBot |-> fromB, toBot |-> toB, depth |-> d]]
  /\ creatingSlot' = s
  /\ UNCHANGED <<botLifecycle, botSchedules>>

\* Models BotHandoffService.create phase 2 (under writeLock): transition to working before launchThread.
CreateHandoffStartLaunch ==
  /\ creatingSlot \in Slots
  /\ handoffs[creatingSlot].status = "pending"
  /\ handoffs' = [handoffs EXCEPT ![creatingSlot].status = "working"]
  /\ UNCHANGED <<botLifecycle, botSchedules, creatingSlot>>

\* Models BotHandoffService.create phase 3a: launchThread succeeds; release writeLock.
CreateHandoffSucceed ==
  /\ creatingSlot \in Slots
  /\ handoffs[creatingSlot].status = "working"
  /\ creatingSlot' = 0
  /\ UNCHANGED <<botLifecycle, botSchedules, handoffs>>

\* Models BotHandoffService.create phase 3b: launchThread fails; guarded updateHandoff + release writeLock.
CreateHandoffFail ==
  /\ creatingSlot \in Slots
  /\ handoffs[creatingSlot].status = "working"
  /\ botLifecycle[handoffs[creatingSlot].fromBot] /= "deleted"
  /\ botLifecycle[handoffs[creatingSlot].toBot] /= "deleted"
  /\ handoffs' = [handoffs EXCEPT ![creatingSlot].status = "failed"]
  /\ creatingSlot' = 0
  /\ UNCHANGED <<botLifecycle, botSchedules>>

\* Models transitionBotHandoff("pending", { type: "start" }) under writeLock.
StartHandoff(s) ==
  /\ creatingSlot = 0
  /\ handoffs[s].status = "pending"
  /\ botLifecycle[handoffs[s].toBot] = "active"
  /\ handoffs' = [handoffs EXCEPT ![s].status = "working"]
  /\ UNCHANGED <<botLifecycle, botSchedules, creatingSlot>>

\* Models transitionBotHandoff("working", { type: "complete" }) under writeLock.
CompleteHandoff(s) ==
  /\ creatingSlot = 0
  /\ handoffs[s].status = "working"
  /\ handoffs' = [handoffs EXCEPT ![s].status = "completed"]
  /\ UNCHANGED <<botLifecycle, botSchedules, creatingSlot>>

\* Models transitionBotHandoff(pending|working, { type: "fail" }) under writeLock.
FailHandoff(s) ==
  /\ creatingSlot = 0
  /\ handoffs[s].status \in ActiveHandoffStatuses
  /\ handoffs' = [handoffs EXCEPT ![s].status = "failed"]
  /\ UNCHANGED <<botLifecycle, botSchedules, creatingSlot>>

\* Models transitionBotHandoff(pending|working, { type: "cancel" }) under writeLock.
CancelHandoff(s) ==
  /\ creatingSlot = 0
  /\ handoffs[s].status \in ActiveHandoffStatuses
  /\ handoffs' = [handoffs EXCEPT ![s].status = "cancelled"]
  /\ UNCHANGED <<botLifecycle, botSchedules, creatingSlot>>

AllDeletedStutter ==
  /\ creatingSlot = 0
  /\ \A b \in Bots : botLifecycle[b] = "deleted"
  /\ UNCHANGED vars

Next ==
  \/ \E b \in Bots :
       LinkSchedule(b) \/ UnlinkSchedule(b) \/ ArchiveBot(b) \/ RestoreBot(b) \/ DeleteBot(b)
  \/ \E s \in Slots, fromB \in Bots, toB \in Bots, d \in 1..MaxDepth :
       CreateHandoffBegin(s, fromB, toB, d)
  \/ CreateHandoffStartLaunch
  \/ CreateHandoffSucceed
  \/ CreateHandoffFail
  \/ \E s \in Slots :
       StartHandoff(s) \/ CompleteHandoff(s) \/ FailHandoff(s) \/ CancelHandoff(s)
  \/ AllDeletedStutter

Spec ==
  /\ Init
  /\ [][Next]_vars
  /\ WF_vars(CreateHandoffStartLaunch \/ CreateHandoffSucceed \/ CreateHandoffFail)
  /\ \A s \in Slots : WF_vars(CompleteHandoff(s) \/ FailHandoff(s) \/ CancelHandoff(s))

TypeOK ==
  /\ botLifecycle \in [Bots -> BotStatuses]
  /\ botSchedules \in [Bots -> 0..1]
  /\ creatingSlot \in (Slots \cup {0})
  /\ \A s \in Slots :
       /\ handoffs[s].status \in HandoffStatuses
       /\ handoffs[s].fromBot \in Bots
       /\ handoffs[s].toBot \in Bots
       /\ handoffs[s].depth \in 0..MaxDepth

DeletedBotNoActiveSchedules ==
  \A b \in Bots : botLifecycle[b] = "deleted" => botSchedules[b] = 0

DeletedBotNoHandoffs ==
  \A s \in Slots :
    handoffs[s].status /= "unused" =>
      (botLifecycle[handoffs[s].fromBot] /= "deleted" /\ botLifecycle[handoffs[s].toBot] /= "deleted")

NoSelfHandoff ==
  \A s \in Slots :
    handoffs[s].status /= "unused" => handoffs[s].fromBot /= handoffs[s].toBot

DepthBounded ==
  \A s \in Slots :
    handoffs[s].status /= "unused" => handoffs[s].depth \in 1..MaxDepth

ActiveHandoffAcyclic ==
  \A b \in Bots : ~Reachable(b, b)

DeletedBotPermanent ==
  [][\A b \in Bots : botLifecycle[b] = "deleted" => botLifecycle'[b] = "deleted"]_vars

TerminalHandoffAbsorbing ==
  [][\A s \in Slots :
    handoffs[s].status \in TerminalHandoffStatuses =>
      (handoffs'[s].status = handoffs[s].status \/ handoffs'[s].status = "unused")]_vars

====
