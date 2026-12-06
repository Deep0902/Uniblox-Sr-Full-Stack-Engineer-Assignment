"use client";

import { useEffect, useState } from "react";
import { callApi, describeError } from "@/lib/api-client";
import { formatUsd } from "@/lib/money";

async function fetchAdminData() {
  const [reportRes, couponsRes] = await Promise.all([
    callApi("/api/admin/report"),
    callApi("/api/admin/coupons"),
  ]);
  if (!reportRes.ok) throw new Error(describeError(reportRes.data, reportRes.status));
  if (!couponsRes.ok) throw new Error(describeError(couponsRes.data, couponsRes.status));
  return { report: reportRes.data, coupons: couponsRes.data.coupons };
}

export default function AdminPage() {
  const [report, setReport] = useState(null);
  const [coupons, setCoupons] = useState([]);
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(false);

  async function refresh() {
    try {
      const data = await fetchAdminData();
      setReport(data.report);
      setCoupons(data.coupons);
    } catch (err) {
      setNotice({ kind: "error", text: err.message });
    }
  }

  useEffect(() => {
    let cancelled = false;
    fetchAdminData()
      .then((data) => {
        if (cancelled) return;
        setReport(data.report);
        setCoupons(data.coupons);
      })
      .catch((err) => {
        if (!cancelled) setNotice({ kind: "error", text: err.message });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function generateCoupon() {
    setBusy(true);
    setNotice(null);
    try {
      const res = await callApi("/api/admin/coupons", { method: "POST" });
      if (res.ok) {
        setNotice({
          kind: "success",
          text: `Generated coupon ${res.data.code} (${res.data.discountPercent}% off, milestone ${res.data.milestone}).`,
        });
      } else {
        setNotice({ kind: "error", text: describeError(res.data, res.status) });
      }
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <p className="rounded-lg border border-black p-3 text-sm">
        Administrative operations. Authentication is not implemented.
      </p>

      {notice && (
        <div
          role={notice.kind === "error" ? "alert" : "status"}
          className={`rounded-lg border border-black p-3 ${notice.kind === "error" ? "font-bold" : ""}`}
        >
          {notice.kind === "error" ? "Error: " : ""}
          {notice.text}
        </div>
      )}

      <div className="flex gap-3">
        <button
          type="button"
          onClick={generateCoupon}
          disabled={busy}
          className="rounded-md border border-black bg-black px-4 py-1 text-white hover:bg-white hover:text-black disabled:opacity-50"
        >
          Generate coupon
        </button>
        <button
          type="button"
          onClick={refresh}
          className="rounded-md border border-black px-4 py-1 hover:bg-black hover:text-white"
        >
          Refresh report
        </button>
      </div>

      {report && (
        <section className="rounded-lg border border-black p-4">
          <h1 className="mb-3 text-xl font-bold">Report</h1>
          <table className="w-full text-left text-sm">
            <tbody>
              <tr className="border-b border-gray-300">
                <th className="py-1">Orders placed</th>
                <td className="py-1">{report.orderCount}</td>
              </tr>
              <tr className="border-b border-gray-300">
                <th className="py-1">Gross revenue</th>
                <td className="py-1">{formatUsd(report.grossRevenueCents)}</td>
              </tr>
              <tr className="border-b border-gray-300">
                <th className="py-1">Total discounts</th>
                <td className="py-1">{formatUsd(report.totalDiscountCents)}</td>
              </tr>
              <tr className="border-b border-gray-300">
                <th className="py-1">Net revenue</th>
                <td className="py-1 font-bold">{formatUsd(report.netRevenueCents)}</td>
              </tr>
              <tr className="border-b border-gray-300">
                <th className="py-1">Coupons (generated / available / redeemed)</th>
                <td className="py-1">
                  {report.coupons.generated} / {report.coupons.available} / {report.coupons.redeemed}
                </td>
              </tr>
              <tr>
                <th className="py-1">Next milestone at order</th>
                <td className="py-1">{report.nextMilestoneAtOrderCount}</td>
              </tr>
            </tbody>
          </table>

          <h2 className="mb-2 mt-4 font-bold">Quantity by product</h2>
          {report.quantityByProduct.length === 0 ? (
            <p className="text-gray-500">No orders yet.</p>
          ) : (
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-black">
                  <th className="py-1">Product</th>
                  <th className="py-1">Quantity</th>
                </tr>
              </thead>
              <tbody>
                {report.quantityByProduct.map((row) => (
                  <tr key={row.productId} className="border-b border-gray-300">
                    <td className="py-1">
                      {row.name} <span className="text-gray-500">({row.productId})</span>
                    </td>
                    <td className="py-1">{row.quantity}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}

      <section className="rounded-lg border border-black p-4">
        <h2 className="mb-3 text-xl font-bold">Coupons</h2>
        {coupons.length === 0 ? (
          <p className="text-gray-500">No coupons generated yet.</p>
        ) : (
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-black">
                <th className="py-1">Code</th>
                <th className="py-1">Milestone</th>
                <th className="py-1">Discount</th>
                <th className="py-1">Status</th>
                <th className="py-1">Order</th>
              </tr>
            </thead>
            <tbody>
              {coupons.map((c) => (
                <tr key={c.code} className="border-b border-gray-300">
                  <td className="py-1 font-mono">{c.code}</td>
                  <td className="py-1">{c.milestone}</td>
                  <td className="py-1">{c.discountPercent}%</td>
                  <td className={`py-1 ${c.status === "AVAILABLE" ? "font-bold" : "text-gray-500"}`}>
                    {c.status}
                  </td>
                  <td className="py-1 font-mono text-xs">{c.redeemedByOrderId ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
