// A small version of the types of React Query. A repo is read without its node_modules, so these stand in for them.
// The names that start with Tl_ are how react-query.mjs knows a function, whatever a repo calls it.

export const TYPES = `
type Fn = (...given: any[]) => any;
export type QueryKey = readonly unknown[];
export type MutationKey = readonly unknown[];
export type DefaultError = Error;
export type QueryFunctionContext<Key = any, Param = any> = { queryKey: Key; pageParam: Param; signal: AbortSignal; meta?: any };
export type QueryFunction<Data = any, Key = any, Param = any> = (context: QueryFunctionContext<Key, Param>) => Data | Promise<Data>;
export type SkipToken = symbol & { skip: true };
export declare const skipToken: SkipToken;
export declare const keepPreviousData: any;
export interface UseQueryOptions<FnData = any, Err = Error, Data = FnData, Key = any> {
  queryKey?: Key;
  queryFn?: ((context: QueryFunctionContext<any, any>) => FnData | Promise<FnData>) | SkipToken;
  select?: (data: FnData) => Data;
  initialData?: FnData | (() => FnData | undefined);
  placeholderData?: any;
  enabled?: any;
  onSuccess?: (data: Data) => void;
  onError?: (error: Err) => void;
  onSettled?: (data: Data | undefined, error: Err | null) => void;
  [option: string]: any;
}
export type QueryOptions<A = any, B = Error, C = A, D = any> = UseQueryOptions<A, B, C, D>;
export type QueryObserverOptions<A = any, B = Error, C = A, D = any, E = any> = UseQueryOptions<A, B, C, D>;
export type FetchQueryOptions<A = any, B = Error, C = A, D = any> = UseQueryOptions<A, B, C, D>;
export type UseSuspenseQueryOptions<A = any, B = Error, C = A, D = any> = UseQueryOptions<A, B, C, D>;
export type DefinedInitialDataOptions<A = any, B = Error, C = A, D = any> = UseQueryOptions<A, B, C, D>;
export type UndefinedInitialDataOptions<A = any, B = Error, C = A, D = any> = UseQueryOptions<A, B, C, D>;
export type InfiniteData<Page = any, Param = any> = { pages: Page[]; pageParams: Param[] };
export interface UseInfiniteQueryOptions<Page = any, Err = Error, Data = InfiniteData<Page>, Key = any, Param = any> {
  queryKey?: any;
  queryFn?: ((context: QueryFunctionContext<any, any>) => Page | Promise<Page>) | SkipToken;
  select?: (data: InfiniteData<Page>) => Data;
  initialPageParam?: any;
  getNextPageParam?: (last: Page, all: Page[], param: any, params: any[]) => any;
  getPreviousPageParam?: (first: Page, all: Page[], param: any, params: any[]) => any;
  [option: string]: any;
}
export interface UseQueryResult<Data = any, Err = Error> {
  data: Data | undefined;
  error: Err | null;
  isLoading: boolean; isPending: boolean; isFetching: boolean; isError: boolean; isSuccess: boolean;
  isRefetching: boolean; isPlaceholderData: boolean; isStale: boolean; isFetched: boolean;
  status: "pending" | "error" | "success"; fetchStatus: string; dataUpdatedAt: number; failureCount: number;
  refetch: Tl_Refetch;
}
export type DefinedUseQueryResult<Data = any, Err = Error> = UseSuspenseQueryResult<Data, Err>;
export type QueryObserverResult<Data = any, Err = Error> = UseQueryResult<Data, Err>;
export interface UseSuspenseQueryResult<Data = any, Err = Error> extends Omit<UseQueryResult<Data, Err>, "data"> { data: Data }
export interface UseInfiniteQueryResult<Data = any, Err = Error> extends UseQueryResult<Data, Err> {
  fetchNextPage: Tl_Refetch; fetchPreviousPage: Tl_Refetch;
  hasNextPage: boolean; hasPreviousPage: boolean; isFetchingNextPage: boolean; isFetchingPreviousPage: boolean;
}
export interface MutateOptions<Data = any, Err = Error, Vars = any, Context = any> {
  onSuccess?: (data: Data, variables: Vars, context: any, more?: any) => any;
  onError?: (error: Err, variables: Vars, context: any, more?: any) => any;
  onSettled?: (data: Data | undefined, error: Err | null, variables: Vars, context: any, more?: any) => any;
}
export interface UseMutationOptions<Data = any, Err = Error, Vars = void, Context = any> extends MutateOptions<Data, Err, Vars, Context> {
  mutationFn?: (variables: Vars, more?: any) => Promise<Data> | Data;
  mutationKey?: any;
  onMutate?: (variables: Vars, more?: any) => any;
  [option: string]: any;
}
export type MutationOptions<A = any, B = Error, C = void, D = any> = UseMutationOptions<A, B, C, D>;
export type UseMutateFunction<Data = any, Err = Error, Vars = any, Context = any> = Tl_Send<Data, Err, Vars, void>;
export type UseMutateAsyncFunction<Data = any, Err = Error, Vars = any, Context = any> = Tl_Send<Data, Err, Vars, Promise<Data>>;
export interface UseMutationResult<Data = any, Err = Error, Vars = any, Context = any> {
  mutate: Tl_Send<Data, Err, Vars, void>;
  mutateAsync: Tl_Send<Data, Err, Vars, Promise<Data>>;
  data: Data | undefined; error: Err | null; variables: Vars | undefined;
  isPending: boolean; isLoading: boolean; isError: boolean; isSuccess: boolean; isIdle: boolean;
  status: "idle" | "pending" | "error" | "success"; failureCount: number; submittedAt: number;
  reset(): void;
}
export interface Tl_Send<Data, Err, Vars, Back> { (variables?: Vars, options?: MutateOptions<Data, Err, Vars>): Back }
export interface Tl_Refetch { (options?: any): Promise<any> }
export interface Tl_Query {
  <FnData = any, Err = Error, Data = FnData, Key = any>(options: UseQueryOptions<FnData, Err, Data, Key>, client?: any): UseQueryResult<Data, Err>;
  <FnData = any, Err = Error, Data = FnData, Key = any>(key: any, fn?: any, options?: any): UseQueryResult<Data, Err>;
}
export interface Tl_SuspenseQuery {
  <FnData = any, Err = Error, Data = FnData, Key = any>(options: UseQueryOptions<FnData, Err, Data, Key>, client?: any): UseSuspenseQueryResult<Data, Err>;
}
export interface Tl_InfiniteQuery {
  <Page = any, Err = Error, Data = InfiniteData<Page>, Key = any, Param = any>(options: UseInfiniteQueryOptions<Page, Err, Data, Key, Param>, client?: any): UseInfiniteQueryResult<Data, Err>;
  <Page = any, Err = Error, Data = InfiniteData<Page>, Key = any, Param = any>(key: any, fn?: any, options?: any): UseInfiniteQueryResult<Data, Err>;
}
export interface Tl_Queries {
  <Datas extends any[]>(options: { queries: readonly [...{ [At in keyof Datas]: UseQueryOptions<Datas[At]> }]; combine?: undefined }, client?: any): { [At in keyof Datas]: UseSuspenseQueryResult<Datas[At]> };
  (options: any, client?: any): any;
}
export interface Tl_Mutation {
  <Data = any, Err = Error, Vars = void, Context = any>(options: UseMutationOptions<Data, Err, Vars, Context>, client?: any): UseMutationResult<Data, Err, Vars, Context>;
  <Data = any, Err = Error, Vars = any, Context = any>(fn: any, options?: any): UseMutationResult<Data, Err, Vars, Context>;
}
export interface Tl_QueryOptions { <FnData = any, Err = Error, Data = FnData, Key = any>(options: UseQueryOptions<FnData, Err, Data, Key>): UseQueryOptions<FnData, Err, Data, Key> }
export interface Tl_InfiniteOptions { <Page = any, Err = Error, Data = InfiniteData<Page>, Key = any, Param = any>(options: UseInfiniteQueryOptions<Page, Err, Data, Key, Param>): UseInfiniteQueryOptions<Page, Err, Data, Key, Param> }
export interface Tl_MutationOptions { <Data = any, Err = Error, Vars = void, Context = any>(options: UseMutationOptions<Data, Err, Vars, Context>): UseMutationOptions<Data, Err, Vars, Context> }
export interface Tl_Fetch {
  <FnData = any, Err = Error, Data = FnData, Key = any>(options: UseQueryOptions<FnData, Err, Data, Key>): Promise<Data>;
  <FnData = any>(key: any, fn?: any, options?: any): Promise<FnData>;
}
export interface Tl_Again { (filters?: any, options?: any, more?: any): Promise<void> }
export interface Tl_Key<Data> extends ReadonlyArray<unknown> { tl_data: Data }
export interface Tl_SetData {
  <Data>(key: Tl_Key<Data>, data?: Data | undefined | ((old: Data | undefined) => Data | undefined), options?: any): Data | undefined;
 <Data = any>(key: any, data?: Data | undefined | ((old: Data | undefined) => Data | undefined), options?: any): Data | undefined }
export interface QueryFilters { queryKey?: any; exact?: boolean; type?: string; predicate?: (query: Query) => boolean; [option: string]: any }
export type InvalidateQueryFilters = QueryFilters;
export interface Query<A = any, B = Error, C = A, D = any> { queryKey: any; queryHash: string; state: any; meta?: any; options: any; [more: string]: any }
export interface Mutation { options: any; state: any; meta?: any; [more: string]: any }
export type DehydratedState = any;
export type QueryClientConfig = any;
export declare class QueryCache { constructor(options?: any); find(filters: any): any; findAll(filters?: any): Query[]; getAll(): Query[]; subscribe(fn: Fn): () => void; clear(): void }
export declare class MutationCache { constructor(options?: any); getAll(): Mutation[]; subscribe(fn: Fn): () => void; clear(): void }
export declare class QueryClient {
  constructor(options?: any);
  invalidateQueries: Tl_Again;
  refetchQueries: Tl_Again;
  resetQueries: Tl_Again;
  fetchQuery: Tl_Fetch;
  prefetchQuery: Tl_Fetch;
  ensureQueryData: Tl_Fetch;
  fetchInfiniteQuery: Tl_Fetch;
  prefetchInfiniteQuery: Tl_Fetch;
  ensureInfiniteQueryData: Tl_Fetch;
  setQueryData: Tl_SetData;
  setQueriesData: Tl_SetData;
  getQueryData<Data>(key: Tl_Key<Data>): Data | undefined;
  getQueryData<Data = any>(key: any): Data | undefined;
  getQueriesData<Data = any>(filters: any): [any, Data | undefined][];
  getQueryState(key: any): any;
  cancelQueries(filters?: any, options?: any): Promise<void>;
  removeQueries(filters?: any): void;
  isFetching(filters?: any): number;
  isMutating(filters?: any): number;
  getQueryCache(): QueryCache;
  getMutationCache(): MutationCache;
  getDefaultOptions(): any;
  setDefaultOptions(options: any): void;
  setQueryDefaults(key: any, options: any): void;
  setMutationDefaults(key: any, options: any): void;
  resumePausedMutations(): Promise<any>;
  mount(): void;
  unmount(): void;
  clear(): void;
}
export declare const useQuery: Tl_Query;
export declare const useSuspenseQuery: Tl_SuspenseQuery;
export declare const usePrefetchQuery: Tl_Fetch;
export declare const useInfiniteQuery: Tl_InfiniteQuery;
export declare const useSuspenseInfiniteQuery: Tl_InfiniteQuery;
export declare const usePrefetchInfiniteQuery: Tl_Fetch;
export declare const useQueries: Tl_Queries;
export declare const useSuspenseQueries: Tl_Queries;
export declare const useMutation: Tl_Mutation;
export declare const queryOptions: Tl_QueryOptions;
export declare const infiniteQueryOptions: Tl_InfiniteOptions;
export declare const mutationOptions: Tl_MutationOptions;
export declare function useQueryClient(client?: any): QueryClient;
export declare function useIsFetching(filters?: any): number;
export declare function useIsMutating(filters?: any): number;
export declare function useMutationState<Result = any>(options?: any): Result[];
export declare function useQueryErrorResetBoundary(): { reset(): void };
export declare function QueryClientProvider(props: { client: QueryClient; children?: any; [option: string]: any }): any;
export declare function HydrationBoundary(props: { state?: any; children?: any; [option: string]: any }): any;
export declare const Hydrate: typeof HydrationBoundary;
export declare function QueryErrorResetBoundary(props: { children?: any }): any;
export declare function dehydrate(client: any, options?: any): any;
export declare function hydrate(client: any, state: any, options?: any): void;
export declare function defaultShouldDehydrateQuery(query: any): boolean;
export declare function hashKey(key: any): string;
export declare const focusManager: any;
export declare const onlineManager: any;
export declare const notifyManager: any;
export declare function isServer(): boolean;
`;
