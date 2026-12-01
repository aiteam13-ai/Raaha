import { useState } from "react";
import { Download, Receipt } from "lucide-react";
import { ApiError, historyApi } from "../lib/api";
import { Button, useToast } from "./ui";

export function ReceiptButtons({ rideId }: { rideId: string }) {
  const toast = useToast();
  const [busy, setBusy] = useState<"html" | "pdf" | null>(null);
  async function get(format: "html" | "pdf") {
    setBusy(format);
    try {
      const blob = await historyApi.receipt(rideId, format);
      const url = URL.createObjectURL(blob);
      if (format === "pdf") { const a = document.createElement("a"); a.href = url; a.download = `raaha-receipt-${rideId.slice(-8)}.pdf`; a.click(); }
      else window.open(url, "_blank", "noopener");
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) { toast(e instanceof ApiError ? e.message : "Couldn't get the receipt", "error"); }
    finally { setBusy(null); }
  }
  return (
    <div className="grid grid-cols-2 gap-2">
      <Button variant="secondary" icon={Receipt} loading={busy === "html"} onClick={() => get("html")}>View receipt</Button>
      <Button variant="secondary" icon={Download} loading={busy === "pdf"} onClick={() => get("pdf")}>Download PDF</Button>
    </div>
  );
}
