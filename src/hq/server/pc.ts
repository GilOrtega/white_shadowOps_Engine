import { PcOrdersSchema, type PcOrders } from "@/engine/shorts/pc";
import { kvGet, kvSet } from "./kv";

/** Lo que pediste desde la app y tu PC todavía no recoge. */
const ORDERS = "wso:pc:orders";
export const getOrders = async (): Promise<PcOrders> => PcOrdersSchema.safeParse(await kvGet<unknown>(ORDERS)).data ?? PcOrdersSchema.parse({});
export const saveOrders = (o: PcOrders) => kvSet(ORDERS, o);
