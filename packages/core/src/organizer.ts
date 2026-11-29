import { randomUUID } from "node:crypto";
import type { latestDaily } from "./overview.js";
import { type PhoneReceipt, phoneReceipts } from "./phone-receipts.js";
import { schemas } from "./schema.js";
import type { Workspace } from "./workspace.js";

interface AgentUpdate {
  name: string;
  generatedAt: string;
}
interface Daily {
  date: string;
  organizer: string;
  file: string;
}
interface Visit {
  agent: AgentUpdate;
  actions: number;
  needsReview: number;
  daily: Daily | null;
  returnedAt: string;
  seen: boolean;
}
interface OrganizerState {
  agent: AgentUpdate | null;
  daily: Daily | null;
  computerAt?: string;
  visits: Visit[];
  consumer?: { deviceId: string; otherDeviceId?: string; selectedDeviceId?: string };
}
const file = ".kaitu/organizer.json";
const events = new WeakMap<Workspace, EventEmitter>();
export function subscribeOrganizer(ws: Workspace, notify: () => void) {
  let emitter = events.get(ws);
  if (!emitter) {
    emitter = new EventEmitter();
    events.set(ws, emitter);
  }
  emitter.on("change", notify);
  return () => {
    emitter.off("change", notify);
  };
}
function state(ws: Workspace): OrganizerState {
  // Multiple services use separate Workspace instances for the same local state.
  // Always read before a synchronous update, including non-consumer updates.
  // This is not a cross-process lock or a sync-folder concurrency guarantee.
  return ws.exists(file) ? ws.readJson<OrganizerState>(file) : { agent: null, daily: null, visits: [] };
}

function store(ws: Workspace, value: OrganizerState) {
  ws.writeJson(file, value, { internal: true });
  events.get(ws)?.emit("change");
}
export interface OrganizerStatus {
  agent: AgentUpdate | null;
  daily: Daily | null;
  away: Visit | null;
  unread: boolean;
  consumer: ReturnType<typeof phoneConsumerStatus>;
}
export function organizerStatus(ws: Workspace): OrganizerStatus {
  const s = state(ws);
  const away = s.visits.at(-1) ?? null;
  return {
    agent: s.agent,
    daily: s.daily,
    away,
    unread: !!away && !away.seen,
    consumer: consumerStatus(s.consumer),
  };
}

const devicePattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type ConsumerStatus =
  | { paused: false; deviceId?: never; otherDeviceId?: never; selectedDeviceId?: never }
  | (NonNullable<OrganizerState["consumer"]> & { paused: boolean });

function consumerStatus(c: OrganizerState["consumer"]): ConsumerStatus {
  if (!c) return { paused: false };
  return { ...c, paused: c.selectedDeviceId ? c.selectedDeviceId !== c.deviceId : !!c.otherDeviceId };
}
export function phoneConsumerStatus(ws: Workspace) {
  return consumerStatus(state(ws).consumer);
}
/** Persist the workspace's pseudonymous identity only when acting for this computer. */
export function ensurePhoneConsumer(ws: Workspace) {
  const s = state(ws);
  if (!s.consumer) {
    s.consumer = { deviceId: randomUUID() };
    store(ws, s);
  }
  return s.consumer;
}
export function selectPhoneConsumer(ws: Workspace, deviceId: string) {
  const s = state(ws);
  const c = s.consumer;
  if (!c || (deviceId !== c.deviceId && deviceId !== c.otherDeviceId)) throw new Error("Unknown computer");
  s.consumer = { ...c, selectedDeviceId: deviceId };
  store(ws, s);
  return consumerStatus(s.consumer);
}
/** The computer named by a valid phone/today.json, if a computer wrote it. */
function computerWriter(today: string | undefined) {
  if (!today) return;
  let value: { generated_at?: string; generator?: { kind?: string; device_id?: string } };
  try {
    value = JSON.parse(today);
  } catch {
    return;
  }
  if (!schemas().builtin("phone-today.schema.json")(value)) return;
  const id = value.generator?.kind === "computer" ? value.generator.device_id : undefined;
  if (typeof id !== "string" || !devicePattern.test(id)) return;
  return { id, generatedAt: Date.parse(value.generated_at ?? "") };
}
export function observePhoneConsumer(ws: Workspace, today?: string) {
  const id = computerWriter(today)?.id;
  if (!id) return;
  const s = state(ws);
  const c = s.consumer;
  if (id === c?.deviceId || id === c?.otherDeviceId) return;
  s.consumer = { deviceId: c?.deviceId ?? randomUUID(), otherDeviceId: id };
  store(ws, s);
}
// A running computer rewrites today's snapshot at every local midnight; a day may last 25 hours.
const writerFresh = 26 * 3600000;
/**
 * Until when this computer leaves the phone snapshots to the computer already keeping them current.
 * The computer opened later yields; choosing this computer, or the other one missing a day, ends it.
 */
export function phoneSnapshotYield(ws: Workspace, today: string | undefined, now: Date) {
  const writer = computerWriter(today);
  if (!writer) return;
  const c = state(ws).consumer;
  if (writer.id === c?.deviceId) return;
  if (c && c.selectedDeviceId === c.deviceId && c.otherDeviceId === writer.id) return;
  const until = writer.generatedAt + writerFresh;
  return until > now.getTime() ? until : undefined;
}
export function computerPhoneGenerator(ws: Workspace) {
  return { kind: "computer" as const, device_id: phoneConsumerStatus(ws).deviceId };
}

/** 只在外部输入处校验；先保存来源和回执摘要，随后电脑才可覆盖快照。 */
export function rememberOrganizer(
  ws: Workspace,
  today: string | undefined,
  receipts: PhoneReceipt[] | undefined,
  daily: ReturnType<typeof latestDaily>,
  now = new Date(),
) {
  observePhoneConsumer(ws, today);
  let incoming: AgentUpdate | undefined;
  if (today) {
    try {
      const value = JSON.parse(today);
      if (schemas().builtin("phone-today.schema.json")(value)) {
        const snapshot = value as { generator?: { kind: string; name: string }; generated_at: string };
        if (snapshot.generator?.kind === "agent")
          incoming = { name: snapshot.generator.name, generatedAt: snapshot.generated_at };
      }
    } catch {
      /* 格式不合法的外部快照不改变来源。 */
    }
  }
  const s = state(ws);
  const before = JSON.stringify(s);
  const agentChanged =
    incoming && (!s.agent || Date.parse(incoming.generatedAt) > Date.parse(s.agent.generatedAt));
  if (incoming && agentChanged) s.agent = incoming;
  const dailyChanged =
    daily &&
    (daily.date !== s.daily?.date || daily.organizer !== s.daily?.organizer || daily.file !== s.daily?.file);
  if (daily) s.daily = { date: daily.date, organizer: daily.organizer, file: daily.file };
  // Drive 的回执与资料在同一目录；电脑处理过的 client_id 在本机账本里，不能再算给整理员。
  const ledger =
    receipts === undefined && agentChanged && ws.exists(".kaitu/phone-actions.json")
      ? ws.readJson<Record<string, unknown>>(".kaitu/phone-actions.json")
      : {};
  const added =
    receipts ??
    (incoming && agentChanged
      ? phoneReceipts(ws).filter(
          (r) =>
            !ledger[r.ref] &&
            Date.parse(r.at) > Date.parse(s.computerAt ?? "1970-01-01") &&
            Date.parse(r.at) <= Date.parse(incoming.generatedAt),
        )
      : []);
  const actions = added.filter((r) => r.kind === "action");
  if (s.agent && (agentChanged || actions.length || (dailyChanged && daily.organizer === s.agent.name))) {
    const previous = s.visits.at(-1);
    const sameVisit = previous?.agent.generatedAt === s.agent.generatedAt;
    const visit: Visit = {
      agent: s.agent,
      actions: (sameVisit ? previous.actions : 0) + actions.length,
      needsReview:
        (sameVisit ? previous.needsReview : 0) +
        actions.filter((r) => r.status === "conflict" || r.status === "rejected").length,
      daily: daily?.organizer === s.agent.name ? s.daily : null,
      returnedAt: now.toISOString(),
      seen: false,
    };
    if (sameVisit) s.visits[s.visits.length - 1] = visit;
    else s.visits.push(visit);
  }
  if (JSON.stringify(s) !== before) store(ws, s);
}
export function rememberComputerSnapshot(ws: Workspace, now: Date) {
  const s = state(ws);
  s.computerAt = now.toISOString();
  store(ws, s);
}
export function markOrganizerSeen(ws: Workspace) {
  const s = state(ws);
  const visit = s.visits.at(-1);
  if (visit && !visit.seen) {
    visit.seen = true;
    store(ws, s);
  }
  return organizerStatus(ws);
}
import { EventEmitter } from "node:events";
