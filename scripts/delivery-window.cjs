// Shared by the pre-build workflow check and the compiled bot.
exports.isDeliveryWindowClosed = function (now = new Date(), forceSend = false) {
  if (forceSend) return false;

  const hour = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Seoul",
    hour: "2-digit",
    hourCycle: "h23",
  }).format(now);

  return Number(hour) >= 14;
};
