import { Platform } from 'react-native';

/**
 * Client for the Grovit Print Agent: a small Windows program on the till PC
 * (repo: grovit-print-agent) that prints to that PC's printers. It listens on
 * localhost only, so only a browser on that same PC can reach it.
 *
 * Task 360: a till with the agent running prints through it; every other device
 * keeps printing through PrintNode.
 */
const PRINT_AGENT_URL = 'http://localhost:4545';

const HEALTH_TIMEOUT_MS = 1500;
/** Settings → Refresh waits longer, so there is time to answer the browser's question about this computer. */
const HEALTH_ASK_TIMEOUT_MS = 15_000;
const LIST_TIMEOUT_MS = 8000;
/** A little longer than the agent's own 30 second limit, so its answer arrives. */
const PRINT_TIMEOUT_MS = 35_000;
/** How long what was last seen is trusted before the agent is asked again. */
const AGENT_CACHE_MS = 60_000;

export interface PrintPayload {
  ip: string;
  port: number;
  type: 'raw';
  content: string | string[];
}

export interface PrintAgentResponse {
  success?: boolean;
  message?: string;
}

/** A Windows printer as the agent reports it. */
export type AgentPrinter = {
  name: string;
  state: 'online' | 'offline' | 'error' | 'unknown';
};

/** What became of a job. `unsure` may still print, so it must not be sent again by itself. */
export type AgentOutcome = 'sent' | 'not-sent' | 'unsure';

/** The parts of a saved printer row that decide where it prints. */
export type RoutedPrinter = {
  name: string;
  connection: string;
  ip_address: string | null;
  is_active: boolean;
};

function isPrintAgentResponse(value: unknown): value is PrintAgentResponse {
  return typeof value === 'object' && value !== null;
}

export async function sendPrintJob(payload: PrintPayload): Promise<PrintAgentResponse> {
  const response = await fetch(`${PRINT_AGENT_URL}/print`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    throw new Error('Print agent unavailable');
  }

  const body: unknown = await response.json();
  return isPrintAgentResponse(body) ? body : {};
}

export async function checkAgentHealth(): Promise<boolean> {
  try {
    const response = await fetch(`${PRINT_AGENT_URL}/health`, {
      method: 'GET',
    });
    return response.ok;
  } catch {
    return false;
  }
}

type AgentReply = { ok: boolean; body: unknown } | 'timeout' | 'unreachable';

async function agentFetch(path: string, timeoutMs: number, init?: RequestInit): Promise<AgentReply> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${PRINT_AGENT_URL}${path}`, { ...init, signal: controller.signal });
    const body: unknown = await response.json().catch(() => null);
    return { ok: response.ok, body };
  } catch {
    // Aborted by the timer, or not running (or blocked by the browser).
    return controller.signal.aborted ? 'timeout' : 'unreachable';
  } finally {
    clearTimeout(timer);
  }
}

/** The agent is a Windows program, so only a browser on Windows ever looks for it. */
function agentPossible(): boolean {
  if (Platform.OS !== 'web' || typeof navigator === 'undefined') return false;
  return /Windows/i.test(navigator.userAgent ?? '');
}

function toAgentPrinter(value: unknown): AgentPrinter | null {
  if (typeof value !== 'object' || value === null || !('name' in value) || typeof value.name !== 'string') return null;
  const state = 'state' in value ? value.state : null;
  return { name: value.name, state: state === 'online' || state === 'offline' || state === 'error' ? state : 'unknown' };
}

async function readAgentPrinters(healthTimeoutMs: number): Promise<AgentPrinter[] | null> {
  const health = await agentFetch('/health', healthTimeoutMs);
  if (typeof health === 'string' || !health.ok) return null;
  const list = await agentFetch('/printers', LIST_TIMEOUT_MS);
  if (typeof list === 'string' || !list.ok || !Array.isArray(list.body)) return null;
  return list.body.map(toAgentPrinter).filter((p): p is AgentPrinter => p !== null);
}

let seen: { printers: AgentPrinter[] | null; at: number } | null = null;
let looking: Promise<AgentPrinter[] | null> | null = null;

function look(healthTimeoutMs: number): Promise<AgentPrinter[] | null> {
  const run = readAgentPrinters(healthTimeoutMs).then((printers) => {
    seen = { printers, at: Date.now() };
    if (looking === run) looking = null;
    return printers;
  });
  looking = run;
  return run;
}

/** Forgets what was last seen, so the next print asks the agent again. */
export function forgetAgent(): void {
  seen = null;
  looking = null;
}

/**
 * The printers of the agent on this computer, or null when there is none.
 * `ask` looks again now and waits for the answer.
 */
export async function getAgentPrinters(ask = false): Promise<AgentPrinter[] | null> {
  if (!agentPossible()) return null;
  if (ask) return look(HEALTH_ASK_TIMEOUT_MS);
  if (seen && Date.now() - seen.at < AGENT_CACHE_MS) return seen.printers;
  // A computer without the agent must not wait on it at every print: answer
  // with what was last seen and look again behind the print.
  if (seen && seen.printers === null) {
    if (!looking) void look(HEALTH_TIMEOUT_MS);
    return null;
  }
  return looking ?? look(HEALTH_TIMEOUT_MS);
}

const sameName = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The printer on this computer that a saved row should print on, or null to
 * leave it to PrintNode. A PrintNode row is matched by name: PrintNode and the
 * agent both use the Windows printer name. Two rows in use under one name are
 * on different computers, which only PrintNode can tell apart.
 */
export function localPrinterName(printer: RoutedPrinter, branchPrinters: RoutedPrinter[], found: AgentPrinter[] | null): string | null {
  if (!found) return null;
  let wanted: string;
  if (printer.connection === 'agent') {
    wanted = printer.ip_address ?? '';
  } else if (printer.connection === 'printnode') {
    wanted = printer.name;
    const twin = branchPrinters.some(
      (p) => p.is_active && p.connection === 'printnode' && p.ip_address !== printer.ip_address && sameName(p.name, printer.name),
    );
    if (twin) return null;
  } else {
    return null;
  }
  if (!wanted.trim()) return null;
  const match = found.find((p) => sameName(p.name, wanted));
  if (!match || match.state === 'offline' || match.state === 'error') return null;
  return match.name;
}

/** The agent gave up waiting on Windows, so the job may or may not be in the queue. */
function mayStillPrint(body: unknown): boolean {
  if (typeof body !== 'object' || body === null || !('error' in body) || typeof body.error !== 'string') return false;
  return /did not answer|stopped unexpectedly/i.test(body.error);
}

/** Sends a finished ESC/POS job, as Base64, to a printer on this computer. */
export async function sendToAgent(printerName: string, base64Content: string): Promise<AgentOutcome> {
  const reply = await agentFetch('/print', PRINT_TIMEOUT_MS, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ printerName, contentType: 'raw_base64', content: base64Content, title: 'Grovit POS Receipt' }),
  });
  if (reply === 'timeout') return 'unsure';
  if (reply !== 'unreachable' && reply.ok) return 'sent';
  forgetAgent();
  return reply !== 'unreachable' && mayStillPrint(reply.body) ? 'unsure' : 'not-sent';
}
