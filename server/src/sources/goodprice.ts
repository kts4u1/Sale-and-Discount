import path from 'node:path';
import {
  goodPriceDeals,
  mergeGoodPrice,
  type Deal,
  type GoodPriceFile,
  type LatLng,
  type Store,
} from '@sale-radar/shared';
import type { AppConfigEnv } from '../config.ts';
import { WatchedJsonFile } from '../lib/json-file.ts';
import type { KcaSource } from './kca.ts';

export type { GoodPriceFile, GoodPriceStore } from '@sale-radar/shared';

/** 전국 격자 파일(업데이트 작업이 받음)과 직접 넣은 server/data/goodprice.json 에서 반경 안의 업소를 돌려준다 */
export class GoodPriceSource {
  private file: WatchedJsonFile<GoodPriceFile>;

  constructor(
    config: AppConfigEnv,
    private readonly kca?: KcaSource,
  ) {
    this.file = new WatchedJsonFile(path.join(config.dataDir, 'goodprice.json'), { stores: [] });
  }

  /** 직접 넣은 CSV 업소 수 */
  async count(): Promise<number> {
    return (await this.file.get()).stores.length;
  }

  async deals(center: LatLng, radius: number): Promise<{ deals: Deal[]; stores: Store[] }> {
    const [extra, tiles, manifest] = await Promise.all([
      this.file.get(),
      this.kca?.goodPriceTiles(center, radius) ?? [],
      this.kca?.manifest() ?? null,
    ]);
    return goodPriceDeals(mergeGoodPrice(manifest, tiles, extra), center, radius);
  }
}
