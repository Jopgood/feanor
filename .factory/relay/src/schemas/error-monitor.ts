// `POST /error-monitor`: a Standard Webhooks alert, parsed after the signature check.
// It is forwarded whole to the factory, which reads it (runner `ErrorMonitorAlert`),
// so this only checks it is an object; unknown keys are kept.
import * as z from "zod";

export const ErrorMonitorAlert = z.looseObject({});
