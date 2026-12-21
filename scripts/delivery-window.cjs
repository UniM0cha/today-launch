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

// The blog has published the day's post as late as 11:01 KST, after the 08:30 run.
// Until this time a run that finds no post keeps rechecking instead of reporting failure.
const POST_WAIT_DEADLINE_MINUTES = 11 * 60 + 30;

exports.isPostWaitOver = function (now = new Date(), forceSend = false) {
  if (forceSend) return true;

  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Seoul",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, Number(value)]));

  return values.hour * 60 + values.minute >= POST_WAIT_DEADLINE_MINUTES;
};
