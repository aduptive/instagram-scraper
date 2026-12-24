import { InstagramScraper } from './scraper';

export { ScrapeError } from './errors';
export { InstagramScraper } from './scraper';
export type {
  ErrorCode,
  FetchFunction,
  GetPostsOptions,
  InstagramPost,
  InstagramProfile,
  MediaItem,
  PostResponse,
  ProfileResponse,
  ScraperConfig,
  ScraperResponse,
  ScrapeWarning,
} from './types';

export default InstagramScraper;
// Read the installed package metadata so releases have a single version source.
// eslint-disable-next-line @typescript-eslint/no-var-requires
export const VERSION: string = require('../package.json').version;
