import { create } from "zustand";

export type Lang = "en" | "hi";
const EN = {
  tagline: "Every path, sorted.", secondary: "Rides that arrive before you ask",
  "greet.morning": "Suprabhat", "greet.afternoon": "Namaste", "greet.evening": "Shubh Sandhya",
  "nav.ride": "Ride", "nav.trips": "Trips", "nav.wallet": "Wallet & safety", "nav.pass": "Commute Pass", "nav.drive": "Drive", "nav.earnings": "Earnings",
  "nav.live": "Live", "nav.approvals": "Approvals", "nav.predict": "Predict impact", "nav.pricing": "Pricing", "nav.safety": "Safety", "nav.rides": "Rides",
  "common.logout": "Log out", "common.live": "Live", "common.reconnecting": "Reconnecting…", "common.cancel": "Cancel", "common.save": "Save", "common.back": "Back", "common.retry": "Try again",
  "login.title": "Sign in to RAAHA", "login.phone": "Mobile number", "login.sendOtp": "Send OTP", "login.verify": "Verify & continue", "login.demo": "Demo accounts (dev only)", "login.otpSent": "We sent a 6-digit code to",
  "ride.where": "Where to?", "ride.book": "Book", "ride.home": "Home", "ride.work": "Work", "ride.payment": "Payment", "ride.noDrivers": "No drivers nearby right now",
  "trips.empty": "No rides yet, your first path starts here", "trips.rebook": "Book again",
  "wallet.balance": "RAAHA Wallet", "wallet.add": "Add money", "wallet.contacts": "Trusted contacts",
  "drive.online": "You're online", "drive.offline": "You're offline", "drive.goOnline": "Go online",
  "earn.today": "Today", "earn.week": "This week",
  "pass.title": "Commute Pass", "pass.today": "Today's rides", "pass.buy": "Buy pass",
} as const;
type Key = keyof typeof EN;
const HI: Record<Key, string> = {
  tagline: "हर राह, आसान।", secondary: "आपके कहने से पहले पहुँचने वाली सवारी",
  "greet.morning": "सुप्रभात", "greet.afternoon": "नमस्ते", "greet.evening": "शुभ संध्या",
  "nav.ride": "सवारी", "nav.trips": "यात्राएँ", "nav.wallet": "वॉलेट और सुरक्षा", "nav.pass": "कम्यूट पास", "nav.drive": "ड्राइव", "nav.earnings": "कमाई",
  "nav.live": "लाइव", "nav.approvals": "अनुमोदन", "nav.predict": "प्रेडिक्ट प्रभाव", "nav.pricing": "किराया", "nav.safety": "सुरक्षा", "nav.rides": "सवारियाँ",
  "common.logout": "लॉग आउट", "common.live": "लाइव", "common.reconnecting": "फिर जुड़ रहे हैं…", "common.cancel": "रद्द करें", "common.save": "सहेजें", "common.back": "वापस", "common.retry": "फिर कोशिश करें",
  "login.title": "RAAHA में साइन इन करें", "login.phone": "मोबाइल नंबर", "login.sendOtp": "OTP भेजें", "login.verify": "सत्यापित करें", "login.demo": "डेमो खाते (केवल डेव)", "login.otpSent": "6 अंकों का कोड भेजा गया:",
  "ride.where": "कहाँ जाना है?", "ride.book": "बुक करें", "ride.home": "घर", "ride.work": "ऑफ़िस", "ride.payment": "भुगतान", "ride.noDrivers": "अभी आस-पास कोई ड्राइवर नहीं",
  "trips.empty": "अभी कोई सवारी नहीं, आपकी पहली राह यहीं से शुरू होती है", "trips.rebook": "फिर बुक करें",
  "wallet.balance": "RAAHA वॉलेट", "wallet.add": "पैसे जोड़ें", "wallet.contacts": "भरोसेमंद संपर्क",
  "drive.online": "आप ऑनलाइन हैं", "drive.offline": "आप ऑफ़लाइन हैं", "drive.goOnline": "ऑनलाइन हों",
  "earn.today": "आज", "earn.week": "इस हफ़्ते",
  "pass.title": "कम्यूट पास", "pass.today": "आज की सवारियाँ", "pass.buy": "पास खरीदें",
};
const DICT = { en: EN as Record<Key, string>, hi: HI };

const read = (): Lang => { try { return localStorage.getItem("raaha.lang") === "hi" ? "hi" : "en"; } catch { return "en"; } };
export const useLang = create<{ lang: Lang; setLang: (l: Lang) => void }>((set) => {
  const lang = read();
  if (typeof document !== "undefined") document.documentElement.lang = lang;
  return { lang, setLang: (l) => { document.documentElement.lang = l; try { localStorage.setItem("raaha.lang", l); } catch { /* ignore */ } set({ lang: l }); } };
});
export function useT() {
  const lang = useLang((s) => s.lang);
  return (k: Key) => DICT[lang][k] ?? EN[k];
}
/** Time-aware greeting: Suprabhat (before noon), Namaste (afternoon), Shubh Sandhya (evening). */
export function greetingKey(d = new Date()): Key {
  const h = d.getHours();
  return h < 12 ? "greet.morning" : h < 17 ? "greet.afternoon" : "greet.evening";
}
