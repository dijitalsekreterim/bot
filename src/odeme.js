// Online ödeme (PayTR) henüz entegre değil. Abonelik iptali ve geri alma bu kancaları çağırır; PayTR'nin
// tekrarlayan ödeme (kart saklama / abonelik) entegrasyonu yapıldığında burası doldurulacak.
// Kancalar hata fırlatırsa iptal yine kaydedilir (müşterinin iptal hakkı ödeme sağlayıcısına bağlı değil),
// sonuç kayda yazılır ve yönetici elle kontrol eder.
const hooks = {
  // TODO(PayTR): İşletmenin tekrarlayan ödeme kaydını iptal et (bir sonraki dönem için çekim yapılmasın).
  // Beklenen dönüş: { ok: true } ya da { ok: false, error }. Şimdilik ödeme alınmadığı için yapılacak bir şey yok.
  cancelRecurring: async (_business) => ({ ok: true, skipped: "paytr_yok" }),
  // TODO(PayTR): Dönem bitmeden iptal geri alınırsa tekrarlayan ödemeyi yeniden etkinleştir.
  resumeRecurring: async (_business) => ({ ok: true, skipped: "paytr_yok" }),
};

async function call(name, business, log = () => {}) {
  try {
    const r = (await hooks[name](business)) || { ok: true };
    if (!r.ok) log(`Ödeme kancası ${name} başarısız: işletme #${business.id}`);
    return r;
  } catch (e) {
    log(`Ödeme kancası ${name} hata verdi: işletme #${business.id}`);
    return { ok: false, error: e && e.message };
  }
}

module.exports = { hooks, call };
