import { defaultDiscoveryStore, discoveryStoreSchema, type DiscoveryStore } from "@/lib/prospecting/model";
import { createJsonStore } from "@/lib/storage/json-store";

/** Client Discovery lives in data/prospecting.json. See createJsonStore for the write and concurrency rules. */
const store = createJsonStore("prospecting.json", discoveryStoreSchema, defaultDiscoveryStore);

export const readDiscoveryStore = (): Promise<DiscoveryStore> => store.read();
export const updateDiscoveryStore = (mutate: (value: DiscoveryStore) => DiscoveryStore | Promise<DiscoveryStore>) => store.update(mutate);
