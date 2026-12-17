// One lease table for the whole app: pointer handlers, gestures and later the
// voice pipeline must arbitrate ownership against the same resources.
import { LeaseManager } from "@jervis/interaction";

export const inputLeases = new LeaseManager();
