import type { AuthResponse } from "@raaha/shared";

export class ApiError extends Error {
  constructor(message: string, public status: number, public body: Record<string, unknown>) { super(message); }
}

export function getToken(): string | null {
  try { return (sessionStorage.getItem("raaha.token") ?? sessionStorage.getItem("pulse.token")); } catch { return null; }
}

/** Dev: the Vite proxy serves /api. Production: VITE_API_URL points at the server (e.g. https://raaha-api.onrender.com). */
export const API_BASE: string = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, "") || "/api";

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getToken();
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...init.headers },
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new ApiError((body.error as string) ?? `Request failed (${res.status})`, res.status, body);
  return body as T;
}

export const api = {
  requestOtp: (identifier: string) => request<{ sent: boolean; devOtp?: string }>("/auth/otp", { method: "POST", body: JSON.stringify({ identifier }) }),
  verifyOtp: (payload: Record<string, unknown>) => request<AuthResponse>("/auth/verify", { method: "POST", body: JSON.stringify(payload) }),
  me: () => request<{ user: AuthResponse["user"] }>("/me"),
  ping: (role: string) => request<{ ok: boolean }>(`/${role}/ping`),
};

import type { DriverPosition, OfferDto, RepositionDto, RideDto, RouteInfo, VehicleType } from "@raaha/shared";
export interface Place { label: string; lat: number; lng: number }
export const geoApi = {
  search: (q: string, near?: { lat: number; lng: number }, signal?: AbortSignal) =>
    request<{ places: Place[] }>(`/geo/search?q=${encodeURIComponent(q)}${near ? `&lat=${near.lat}&lng=${near.lng}` : ""}`, { signal }),
  reverse: (lat: number, lng: number) => request<{ place: Place }>(`/geo/reverse?lat=${lat}&lng=${lng}`),
  route: (a: { lat: number; lng: number }, b: { lat: number; lng: number }) =>
    request<RouteInfo>(`/geo/route?fromLat=${a.lat}&fromLng=${a.lng}&toLat=${b.lat}&toLng=${b.lng}`),
};
export const driverApi = {
  me: () => request<{ online: boolean; approved: boolean; approvalStatus?: string; rejectReason?: string | null; vehicleType: VehicleType; lat: number | null; lng: number | null; activeRide: RideDto | null; pendingOffer: OfferDto | null; reposition?: RepositionDto | null }>("/driver/me"),
  setOnline: (online: boolean) => request<{ online: boolean }>("/driver/status", { method: "POST", body: JSON.stringify({ online }) }),
  nearby: (lat: number, lng: number, radiusKm = 5) => request<{ drivers: DriverPosition[] }>(`/drivers/nearby?lat=${lat}&lng=${lng}&radiusKm=${radiusKm}`),
};

import type { CreateRideInput, EstimateResponse } from "@raaha/shared";
export const rideApi = {
  estimate: (a: { lat: number; lng: number }, b: { lat: number; lng: number }, promo?: string, signal?: AbortSignal) =>
    request<EstimateResponse>(`/fare/estimate?pickupLat=${a.lat}&pickupLng=${a.lng}&dropLat=${b.lat}&dropLng=${b.lng}${promo ? `&promo=${encodeURIComponent(promo)}` : ""}`, { signal }),
  create: (input: CreateRideInput) => request<{ ride: RideDto }>("/rides", { method: "POST", body: JSON.stringify(input) }),
  active: () => request<{ ride: RideDto | null }>("/rides/active"),
  cancel: (id: string, reason?: string) => request<{ ride: RideDto }>(`/rides/${id}/cancel`, { method: "POST", body: JSON.stringify({ reason }) }),
  adminList: () => request<{ rides: (RideDto & { riderName: string })[] }>("/admin/rides"),
};

export const tripApi = {
  accept: (offerId: string) => request<{ ride: RideDto }>(`/driver/offers/${offerId}/accept`, { method: "POST" }),
  decline: (offerId: string) => request<{ ok: boolean }>(`/driver/offers/${offerId}/decline`, { method: "POST" }),
  arrived: (id: string) => request<{ ride: RideDto }>(`/driver/rides/${id}/arrived`, { method: "POST" }),
  start: (id: string, otp: string) => request<{ ride: RideDto }>(`/driver/rides/${id}/start`, { method: "POST", body: JSON.stringify({ otp }) }),
  end: (id: string) => request<{ ride: RideDto }>(`/driver/rides/${id}/end`, { method: "POST" }),
  cancel: (id: string, reason?: string) => request<{ ride: RideDto }>(`/driver/rides/${id}/cancel`, { method: "POST", body: JSON.stringify({ reason }) }),
};

// ---------------------------------------------------------------- Phase 5
import type { ChatMsg, EarningsView, HistoryPage, RideDetail, ShareView, SosDto, TrustedContactDto, WalletView } from "@raaha/shared";

async function requestBlob(path: string): Promise<Blob> {
  const token = getToken();
  const res = await fetch(`${API_BASE}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!res.ok) throw new ApiError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `Request failed (${res.status})`, res.status, {});
  return res.blob();
}
const qs = (o: Record<string, string | number | undefined>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== "" && v !== "all") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};

export const walletApi = {
  get: () => request<WalletView>("/wallet"),
  topup: (amount: number, method: "upi" | "card") => request<WalletView>("/wallet/topup", { method: "POST", body: JSON.stringify({ amount, method }) }),
  earnings: () => request<EarningsView>("/driver/earnings"),
};
export const historyApi = {
  list: (role: "passenger" | "driver", f: { status?: string; range?: string; q?: string; before?: string }) =>
    request<HistoryPage>(`${role === "driver" ? "/driver/rides/history" : "/rides/history"}${qs({ ...f, limit: 20 })}`),
  detail: (id: string) => request<RideDetail>(`/rides/${id}/detail`),
  rate: (id: string, body: { stars: number; tags: string[]; comment?: string; tip?: number }) => request<{ ok: boolean }>(`/rides/${id}/rate`, { method: "POST", body: JSON.stringify(body) }),
  receipt: (id: string, format: "html" | "pdf") => requestBlob(`/rides/${id}/receipt?format=${format}`),
};
export const safetyApi = {
  sos: (rideId: string, body: { lat?: number; lng?: number; note?: string }) => request<{ sos: SosDto }>(`/rides/${rideId}/sos`, { method: "POST", body: JSON.stringify(body) }),
  share: (rideId: string) => request<{ token: string; expiresAt: string }>(`/rides/${rideId}/share`, { method: "POST" }),
  unshare: (rideId: string) => request<{ ok: boolean }>(`/rides/${rideId}/share`, { method: "DELETE" }),
  contacts: () => request<{ contacts: TrustedContactDto[] }>("/contacts"),
  addContact: (name: string, phone: string) => request<{ contact: TrustedContactDto }>("/contacts", { method: "POST", body: JSON.stringify({ name, phone }) }),
  removeContact: (id: string) => request<{ ok: boolean }>(`/contacts/${id}`, { method: "DELETE" }),
  chat: (rideId: string) => request<{ messages: ChatMsg[] }>(`/rides/${rideId}/chat`),
  adminSos: () => request<{ sos: SosDto[] }>("/admin/sos"),
  resolveSos: (id: string) => request<{ sos: SosDto }>(`/admin/sos/${id}/resolve`, { method: "POST" }),
  /** Public (no auth): the unguessable token is the credential. */
  publicView: async (token: string): Promise<ShareView> => {
    const res = await fetch(`${API_BASE}/share/${encodeURIComponent(token)}`);
    const body = (await res.json().catch(() => ({}))) as ShareView & { error?: string };
    if (!res.ok) throw new ApiError(body.error ?? "Couldn't load tracking", res.status, body as unknown as Record<string, unknown>);
    return body;
  },
};

// ---------------------------------------------------------------- Phase 6: admin
import type { DisputeDto, Kpis, PendingDriverDto, PerfReport, PricingConfig, SimConfig, SimStatus } from "@raaha/shared";
export const adminApi = {
  kpis: (windowMin = 30) => request<Kpis>(`/admin/kpis?windowMin=${windowMin}`),
  sim: () => request<{ status: SimStatus }>("/admin/sim"),
  simStart: (cfg: Partial<SimConfig>) => request<{ status: SimStatus }>("/admin/sim/start", { method: "POST", body: JSON.stringify(cfg) }),
  simStop: () => request<{ status: SimStatus }>("/admin/sim/stop", { method: "POST" }),
  simReset: () => request<{ status: SimStatus }>("/admin/sim/reset", { method: "POST" }),
  simSpeed: (speed: number) => request<{ status: SimStatus }>("/admin/sim/speed", { method: "POST", body: JSON.stringify({ speed }) }),
  simPerf: () => request<{ report: PerfReport; status: SimStatus }>("/admin/sim/perf"),
  drivers: (status: string) => request<{ drivers: PendingDriverDto[]; counts: { pending: number; approved: number; rejected: number } }>(`/admin/drivers?status=${status}`),
  approve: (id: string) => request<{ ok: boolean }>(`/admin/drivers/${id}/approve`, { method: "POST" }),
  reject: (id: string, reason: string) => request<{ ok: boolean }>(`/admin/drivers/${id}/reject`, { method: "POST", body: JSON.stringify({ reason }) }),
  pricing: () => request<{ config: PricingConfig; surge: string }>("/admin/config/pricing"),
  savePricing: (c: PricingConfig) => request<{ config: PricingConfig; surge: string }>("/admin/config/pricing", { method: "PUT", body: JSON.stringify(c) }),
  disputes: (status = "all") => request<{ disputes: DisputeDto[] }>(`/admin/disputes?status=${status}`),
  resolveDispute: (id: string, body: { action: "refund" | "dismiss"; amount?: number; note?: string }) => request<{ dispute: DisputeDto }>(`/admin/disputes/${id}/resolve`, { method: "POST", body: JSON.stringify(body) }),
};
export const disputeApi = {
  report: (rideId: string, category: string, message: string) => request<{ dispute: DisputeDto }>(`/rides/${rideId}/dispute`, { method: "POST", body: JSON.stringify({ category, message }) }),
};

// ---------------------------------------------------------------- Phase 7: Pulse
import type { CompareResultDto, ForecastView, PulseConfig, PulseScoreDto, PulseStatus } from "@raaha/shared";
export const pulseApi = {
  status: () => request<PulseStatus>("/admin/pulse"),
  setConfig: (c: PulseConfig) => request<PulseStatus>("/admin/pulse", { method: "PUT", body: JSON.stringify(c) }),
  forecast: (horizon = 10) => request<ForecastView>(`/forecast/zones?horizon=${horizon}`),
  compareRun: (body: Record<string, number>) => request<{ result: CompareResultDto }>("/admin/compare/run", { method: "POST", body: JSON.stringify(body) }),
  compareLatest: () => request<{ result: CompareResultDto | null }>("/admin/compare/latest"),
  compareGet: (id: string) => request<{ result: CompareResultDto }>(`/admin/compare/${id}`),
  // drivers
  score: () => request<{ pulse: PulseScoreDto; enabled: boolean }>("/driver/pulse"),
  accept: (id: string) => request<{ suggestion: RepositionDto }>(`/driver/reposition/${id}/accept`, { method: "POST" }),
  ignore: (id: string) => request<{ ok: boolean }>(`/driver/reposition/${id}/ignore`, { method: "POST" }),
};

// ---------------------------------------------------------------- Commute Pass
import type { CommutePassDto, CommuteStats, PassBreakdown, PassRequest, TodayDto } from "@raaha/shared";
export type PassDraft = Omit<PassRequest, "daysOfWeek" | "morningWindow" | "eveningWindow" | "direction" | "oneWayLeg" | "vehicleType" | "periodDays"> & Partial<Pick<PassRequest, "daysOfWeek" | "morningWindow" | "eveningWindow" | "direction" | "oneWayLeg" | "vehicleType" | "periodDays">>;
export const commuteApi = {
  quote: (d: PassDraft, signal?: AbortSignal) => request<{ breakdown: PassBreakdown }>("/commute/quote", { method: "POST", body: JSON.stringify(d), signal }),
  buy: (d: PassDraft, paymentMethod: "wallet" | "upi" | "card") => request<{ pass: CommutePassDto }>("/commute/passes", { method: "POST", body: JSON.stringify({ ...d, paymentMethod }) }),
  list: () => request<{ passes: CommutePassDto[] }>("/commute/passes"),
  today: () => request<TodayDto>("/commute/today"),
  skip: (id: string, date: string) => request<{ pass: CommutePassDto }>(`/commute/passes/${id}/skip`, { method: "POST", body: JSON.stringify({ date }) }),
  unskip: (id: string, date: string) => request<{ pass: CommutePassDto }>(`/commute/passes/${id}/unskip`, { method: "POST", body: JSON.stringify({ date }) }),
  pause: (id: string) => request<{ pass: CommutePassDto }>(`/commute/passes/${id}/pause`, { method: "POST" }),
  resume: (id: string) => request<{ pass: CommutePassDto }>(`/commute/passes/${id}/resume`, { method: "POST" }),
  cancel: (id: string) => request<{ pass: CommutePassDto }>(`/commute/passes/${id}/cancel`, { method: "POST" }),
  renew: (id: string, paymentMethod: "wallet" | "upi" | "card") => request<{ pass: CommutePassDto }>(`/commute/passes/${id}/renew`, { method: "POST", body: JSON.stringify({ paymentMethod }) }),
  adminStats: () => request<CommuteStats>("/admin/commute/stats"),
};
