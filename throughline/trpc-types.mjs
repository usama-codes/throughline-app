// A small version of the types of tRPC. A repo is read without its node_modules, so these stand in for them.
//
// They do what tRPC's own types do: `api.post.create` is read from the type of the router, one name after the other, so
// TypeScript itself knows which procedure is meant. The names that start with Tl_ are how trpc.mjs knows a function.
// Each carries *At*: where in which router its procedure is, as { path: "post.create", root: the router }.

const SERVER = `
type Fn = (...given: any[]) => any;
type Tl_IsAny<T> = 0 extends 1 & T ? true : false;
type Tl_Over<A, B> = Tl_IsAny<B> extends true ? A : unknown extends B ? A : Tl_IsAny<A> extends true ? A : Omit<A, keyof B> & B;
type Tl_Context<T> = T extends (...given: any[]) => infer Given ? Awaited<Given> : T;
type Tl_Parsed<S> = Tl_IsAny<S> extends true ? any : S extends { _output: infer O } ? O : S extends { "~standard": { types?: { output: infer O } } } ? O : S extends (given: any) => infer O ? O : any;
type Tl_Both<A, B> = unknown extends A ? B : A & B;

export interface Tl_Done<More> { ok: boolean; more: More; data?: any; error?: any }
export interface Tl_Next { <More = {}>(given?: { ctx?: More; input?: any; getRawInput?: any }): Promise<Tl_Done<More>> }
export interface Tl_Given<Ctx, In> { ctx: Ctx; input: In; signal: AbortSignal | undefined; path: string; type: "query" | "mutation" | "subscription"; info: any }
export interface Tl_GivenBefore<Ctx, In, Meta> extends Tl_Given<Ctx, In> { next: Tl_Next; meta: Meta | undefined; rawInput: unknown; getRawInput: () => Promise<unknown> }
export interface Tl_Before<Ctx, More> { (given: any): Promise<Tl_Done<More>>; unstable_pipe: Tl_Pipe<Ctx, More>; concat: Tl_Pipe<Ctx, More> }
export interface Tl_Pipe<Ctx, More> { <Next = {}>(fn: (given: Tl_GivenBefore<Tl_Over<Ctx, More>, any, any>) => Promise<Tl_Done<Next>> | Tl_Done<Next>): Tl_Before<Ctx, Tl_Over<More, Next>> }

export interface Tl_Procedure<Kind, In, Out> { (given?: any): Promise<Out>; _def: { kind: Kind; in: In; out: Out; [more: string]: any } }
export interface Tl_Resolve<Kind, Ctx, In> { <Out>(fn: (given: Tl_Given<Ctx, In>) => Out): Tl_Procedure<Kind, In, Awaited<Out>> }
export interface Tl_Builder<Ctx, Meta, In> {
  input<S>(schema: S): Tl_Builder<Ctx, Meta, Tl_Both<In, Tl_Parsed<S>>>;
  output(schema: any): Tl_Builder<Ctx, Meta, In>;
  meta(meta: any): Tl_Builder<Ctx, Meta, In>;
  use<More = {}>(fn: (given: Tl_GivenBefore<Ctx, In, Meta>) => Promise<Tl_Done<More>> | Tl_Done<More>): Tl_Builder<Tl_Over<Ctx, More>, Meta, In>;
  concat<Ctx2, Meta2, In2>(other: Tl_Builder<Ctx2, Meta2, In2>): Tl_Builder<Tl_Over<Ctx, Ctx2>, Meta, Tl_Both<In, In2>>;
  unstable_concat<Ctx2, Meta2, In2>(other: Tl_Builder<Ctx2, Meta2, In2>): Tl_Builder<Tl_Over<Ctx, Ctx2>, Meta, Tl_Both<In, In2>>;
  query: Tl_Resolve<"query", Ctx, In>;
  mutation: Tl_Resolve<"mutation", Ctx, In>;
  subscription: Tl_Resolve<"subscription", Ctx, In>;
  experimental_caller(caller: any): Tl_Builder<Ctx, Meta, In>;
  _def: any;
}
export interface Tl_RouterOf<Record> { _def: { record: Record; procedures: any; [more: string]: any }; createCaller(ctx: any, options?: any): Tl_Caller<Record, Record, ""> }
export type Tl_Router<Record> = Tl_RouterOf<Record> & Record;
export type Tl_Record<R> = R extends { _def: { record: infer Record } } ? Record : R;
export type Tl_Step<Path extends string, Name> = Path extends "" ? Name & string : \`\${Path}.\${Name & string}\`;
export interface Tl_Ask<In, Out, At> { (input?: In, options?: any): Promise<Out> }
export type Tl_Caller<Record, Root, Path extends string> = {
  [Name in keyof Record]: Record[Name] extends Tl_Procedure<any, infer In, infer Out>
    ? Tl_Ask<In, Out, { path: Tl_Step<Path, Name>; root: Root }>
    : Tl_Caller<Tl_Record<Record[Name]>, Root, Tl_Step<Path, Name>>;
};
export interface Tl_MakesCaller { <R>(router: R): (ctx?: any, options?: any) => Tl_Caller<Tl_Record<R>, Tl_Record<R>, ""> }

export interface Tl_Root<Ctx, Meta> {
  procedure: Tl_Builder<Ctx, Meta, unknown>;
  middleware<More = {}>(fn: (given: Tl_GivenBefore<Ctx, any, Meta>) => Promise<Tl_Done<More>> | Tl_Done<More>): Tl_Before<Ctx, More>;
  router<Record>(record: Record): Tl_Router<Record>;
  mergeRouters: Tl_Merge;
  createCallerFactory: Tl_MakesCaller;
  _config: any;
}
export interface Tl_Merge {
  <A>(a: Tl_RouterOf<A>): Tl_Router<A>;
  <A, B>(a: Tl_RouterOf<A>, b: Tl_RouterOf<B>): Tl_Router<A & B>;
  <A, B, C>(a: Tl_RouterOf<A>, b: Tl_RouterOf<B>, c: Tl_RouterOf<C>): Tl_Router<A & B & C>;
  <A, B, C, D>(a: Tl_RouterOf<A>, b: Tl_RouterOf<B>, c: Tl_RouterOf<C>, d: Tl_RouterOf<D>): Tl_Router<A & B & C & D>;
  <A, B, C, D, E>(a: Tl_RouterOf<A>, b: Tl_RouterOf<B>, c: Tl_RouterOf<C>, d: Tl_RouterOf<D>, e: Tl_RouterOf<E>): Tl_Router<A & B & C & D & E>;
  <A, B, C, D, E, F>(a: Tl_RouterOf<A>, b: Tl_RouterOf<B>, c: Tl_RouterOf<C>, d: Tl_RouterOf<D>, e: Tl_RouterOf<E>, f: Tl_RouterOf<F>): Tl_Router<A & B & C & D & E & F>;
  (...routers: any[]): any;
}
export interface Tl_Init<Ctx, Meta> {
  context<T>(): Tl_Init<Tl_Context<T>, Meta>;
  meta<T>(): Tl_Init<Ctx, T>;
  create(options?: any): Tl_Root<Ctx, Meta>;
}
export declare const initTRPC: Tl_Init<object, any>;
export declare const mergeRouters: Tl_Merge;
export declare function lazy<M>(load: () => Promise<M>): M extends Tl_RouterOf<any> ? M : M extends { default: infer Only } ? Only : M[keyof M];
export declare const experimental_lazy: typeof lazy;
export declare const createCallerFactory: () => Tl_MakesCaller;
export declare const experimental_standaloneMiddleware: any;
export declare const experimental_trpcMiddleware: any;
export declare const callProcedure: any;
export declare const callTRPCProcedure: any;
export declare const getTRPCErrorFromUnknown: any;
export declare const getErrorShape: any;
export declare const StandardSchemaV1Error: any;
export declare const sse: any;
export declare const tracked: any;
export declare const transformTRPCResponse: any;
export declare const isTrackedEnvelope: any;
export declare class TRPCError extends Error { constructor(options: { message?: string; code: string; cause?: unknown }); code: string; cause?: any }
export type TRPC_ERROR_CODE_KEY = string;
export type AnyRouter = Tl_RouterOf<any>;
export type AnyTRPCRouter = AnyRouter;
export type AnyProcedure = Tl_Procedure<any, any, any>;
export type AnyTRPCProcedure = AnyProcedure;
export type TRPCRouterRecord = { [name: string]: any };
export type inferAsyncReturnType<F extends Fn> = Awaited<ReturnType<F>>;
export type inferProcedureInput<P> = P extends Tl_Procedure<any, infer In, any> ? In : any;
export type inferProcedureOutput<P> = P extends Tl_Procedure<any, any, infer Out> ? Out : any;
type Tl_Inputs<Record> = { [Name in keyof Record]: Record[Name] extends Tl_Procedure<any, infer In, any> ? In : Tl_Inputs<Tl_Record<Record[Name]>> };
type Tl_Outputs<Record> = { [Name in keyof Record]: Record[Name] extends Tl_Procedure<any, any, infer Out> ? Out : Tl_Outputs<Tl_Record<Record[Name]>> };
export type inferRouterInputs<R> = Tl_Inputs<Tl_Record<R>>;
export type inferRouterOutputs<R> = Tl_Outputs<Tl_Record<R>>;
export type inferRouterContext<R> = any;
`;

const CLIENT = `
import type { Tl_Ask, Tl_Procedure, Tl_Record, Tl_Step } from "@trpc/server";
export type Tl_Client<Record, Root, Path extends string> = {
  [Name in keyof Record]: Record[Name] extends Tl_Procedure<infer Kind, infer In, infer Out>
    ? { [Verb in Kind extends "query" ? "query" : Kind extends "mutation" ? "mutate" : "subscribe"]: Tl_Ask<In, Out, { path: Tl_Step<Path, Name>; root: Root }> }
    : Tl_Client<Tl_Record<Record[Name]>, Root, Tl_Step<Path, Name>>;
};
export type TRPCClient<R> = Tl_Client<Tl_Record<R>, Tl_Record<R>, "">;
export type CreateTRPCClient<R> = TRPCClient<R>;
export type CreateTRPCProxyClient<R> = TRPCClient<R>;
export declare function createTRPCClient<R>(options: any): TRPCClient<R>;
export declare function createTRPCProxyClient<R>(options: any): TRPCClient<R>;
export declare function createTRPCUntypedClient<R>(options: any): any;
export declare const createTRPCClientProxy: any;
export declare const getUntypedClient: any;
export declare const httpLink: any;
export declare const httpBatchLink: any;
export declare const httpBatchStreamLink: any;
export declare const unstable_httpBatchStreamLink: any;
export declare const httpSubscriptionLink: any;
export declare const unstable_httpSubscriptionLink: any;
export declare const localLink: any;
export declare const unstable_localLink: any;
export declare const experimental_formDataLink: any;
export declare const loggerLink: any;
export declare const retryLink: any;
export declare const splitLink: any;
export declare const wsLink: any;
export declare const createWSClient: any;
export declare const isFormData: any;
export declare const isNonJsonSerializable: any;
export declare const isTRPCClientError: (given: unknown) => boolean;
export declare class TRPCClientError<R = any> extends Error { static from(cause: any, options?: any): TRPCClientError<any>; data: any; shape: any; cause: any; meta: any }
export type TRPCClientErrorLike<R = any> = { message: string; data: any; shape: any };
export type TRPCLink<R = any> = any;
export type Operation<In = any> = any;
`;

// The hooks of `api.post.all.useQuery(input, options)`, and `api.useUtils()`.
const HOOKS = `
import type { Tl_Ask, Tl_Procedure, Tl_Record, Tl_Step } from "@trpc/server";
import type { Tl_Client } from "@trpc/client";
import type { InfiniteData, QueryClient, UseInfiniteQueryResult, UseMutationOptions, UseMutationResult, UseQueryOptions, UseQueryResult, UseSuspenseQueryResult } from "@tanstack/react-query";
export type { TRPCClientErrorLike } from "@trpc/client";
export { createTRPCClient, createTRPCProxyClient, TRPCClientError } from "@trpc/client";

export interface Tl_AskQuery<In, Out, At> { <Data = Out>(input?: In, options?: UseQueryOptions<Out, any, Data>): UseQueryResult<Data, any> }
export interface Tl_AskSuspense<In, Out, At> { <Data = Out>(input?: In, options?: UseQueryOptions<Out, any, Data>): [Data, UseSuspenseQueryResult<Data, any>] }
export interface Tl_AskInfinite<In, Out, At> { <Data = InfiniteData<Out>>(input?: any, options?: any): UseInfiniteQueryResult<Data, any> }
export interface Tl_AskSuspenseInfinite<In, Out, At> { <Data = InfiniteData<Out>>(input?: any, options?: any): [Data, UseInfiniteQueryResult<Data, any>] }
export interface Tl_AskMutation<In, Out, At> { (options?: UseMutationOptions<Out, any, In>): UseMutationResult<Out, any, In> }
export interface Tl_AskOptions<In, Out, At> { (input?: In, options?: any): UseQueryOptions<Out, any, Out> }
export interface Tl_AskEarly<In, Out, At> { (input?: In, options?: any): Promise<void> }
export interface Tl_AskAgain<In, Out, At> { (input?: any, filters?: any, options?: any): Promise<void> }
export interface Tl_AskSet<In, Out, At> { (input: any, data: Out | undefined | ((old: Out | undefined) => Out | undefined), options?: any): Out | undefined }
export interface Tl_AskSetPages<In, Out, At> { (input: any, data: InfiniteData<Out> | undefined | ((old: InfiniteData<Out> | undefined) => InfiniteData<Out> | undefined), options?: any): any }
export interface Tl_AskGet<In, Out, At> { (input?: In): Out | undefined }
export interface Tl_AskGetPages<In, Out, At> { (input?: any): InfiniteData<Out> | undefined }

export interface Tl_QueryHooks<In, Out, At> {
  useQuery: Tl_AskQuery<In, Out, At>;
  useSuspenseQuery: Tl_AskSuspense<In, Out, At>;
  useInfiniteQuery: Tl_AskInfinite<In, Out, At>;
  useSuspenseInfiniteQuery: Tl_AskSuspenseInfinite<In, Out, At>;
  usePrefetchQuery: Tl_AskEarly<In, Out, At>;
  usePrefetchInfiniteQuery: Tl_AskEarly<In, Out, At>;
}
export interface Tl_MutationHooks<In, Out, At> { useMutation: Tl_AskMutation<In, Out, At> }
export type Tl_Hooks<Record, Root, Path extends string> = {
  [Name in keyof Record]: Record[Name] extends Tl_Procedure<infer Kind, infer In, infer Out>
    ? Kind extends "query"
      ? Tl_QueryHooks<In, Out, { path: Tl_Step<Path, Name>; root: Root }>
      : Kind extends "mutation"
        ? Tl_MutationHooks<In, Out, { path: Tl_Step<Path, Name>; root: Root }>
        : { useSubscription: any }
    : Tl_Hooks<Tl_Record<Record[Name]>, Root, Tl_Step<Path, Name>>;
};
export interface Tl_ManyAgain<At> { invalidate: Tl_AskAgain<any, any, At>; refetch: Tl_AskAgain<any, any, At>; reset: Tl_AskAgain<any, any, At>; cancel(...given: any[]): Promise<void> }
export interface Tl_QueryUtils<In, Out, At> extends Tl_ManyAgain<At> {
  fetch: Tl_Ask<In, Out, At>;
  ensureData: Tl_Ask<In, Out, At>;
  prefetch: Tl_AskEarly<In, Out, At>;
  fetchInfinite: Tl_Ask<any, InfiniteData<Out>, At>;
  prefetchInfinite: Tl_AskEarly<any, Out, At>;
  setData: Tl_AskSet<In, Out, At>;
  setInfiniteData: Tl_AskSetPages<In, Out, At>;
  getData: Tl_AskGet<In, Out, At>;
  getInfiniteData: Tl_AskGetPages<In, Out, At>;
  queryOptions: Tl_AskOptions<In, Out, At>;
  infiniteQueryOptions: Tl_AskOptions<In, Out, At>;
}
export type Tl_Utils<Record, Root, Path extends string> = Tl_ManyAgain<{ path: Path; root: Root }> & {
  [Name in keyof Record]: Record[Name] extends Tl_Procedure<infer Kind, infer In, infer Out>
    ? Tl_QueryUtils<In, Out, { path: Tl_Step<Path, Name>; root: Root }>
    : Tl_Utils<Tl_Record<Record[Name]>, Root, Tl_Step<Path, Name>>;
};
export type Tl_Listed<Record, Root, Path extends string> = {
  [Name in keyof Record]: Record[Name] extends Tl_Procedure<any, infer In, infer Out>
    ? Tl_AskOptions<In, Out, { path: Tl_Step<Path, Name>; root: Root }>
    : Tl_Listed<Tl_Record<Record[Name]>, Root, Tl_Step<Path, Name>>;
};
type Tl_More<R> = { client: Tl_Client<R, R, "">; queryClient: QueryClient; ssrContext: any; dehydrate(options?: any): any };
export type Tl_AllHooks<R> = Tl_Hooks<R, R, ""> & {
  useUtils(): Tl_Utils<R, R, ""> & Tl_More<R>;
  useContext(): Tl_Utils<R, R, ""> & Tl_More<R>;
  useQueries<T extends readonly any[]>(list: (t: Tl_Listed<R, R, "">) => readonly [...T], context?: any): { [At in keyof T]: T[At] extends UseQueryOptions<infer Data, any, any> ? UseQueryResult<Data> : any };
  useSuspenseQueries(list: (t: Tl_Listed<R, R, "">) => any): [any[], any[]];
  createClient(options: any): any;
  Provider: (props: any) => any;
};
export type CreateTRPCReact<R, Ssr = any, Flags = any> = Tl_AllHooks<Tl_Record<R>>;
export declare function createTRPCReact<R, Ssr = any, Flags = any>(options?: any): Tl_AllHooks<Tl_Record<R>>;
export declare const createReactQueryHooks: typeof createTRPCReact;
export declare function createTRPCQueryUtils<R>(options: any): Tl_Utils<Tl_Record<R>, Tl_Record<R>, ""> & Tl_More<Tl_Record<R>>;
export interface Tl_KeyOf { (procedure: any, input?: any, type?: any): any }
export declare const getQueryKey: Tl_KeyOf;
export declare const getMutationKey: any;
export declare const useQueryClient: any;
export type { inferRouterInputs as inferReactQueryProcedureOptions } from "@trpc/server";
export { httpLink, httpBatchLink, httpBatchStreamLink, unstable_httpBatchStreamLink, loggerLink, splitLink } from "@trpc/client";
`;

const NEXT = `
import type { Tl_Record } from "@trpc/server";
import type { Tl_AllHooks } from "@trpc/react-query";
export type CreateTRPCNext<R, Ssr = any, Flags = any> = Tl_AllHooks<Tl_Record<R>> & { withTRPC: any };
export declare function createTRPCNext<R, Ssr = any, Flags = any>(options: any): CreateTRPCNext<R>;
export declare const setupTRPC: any;
export type WithTRPCConfig<R = any> = any;
`;

// `createServerSideHelpers({ router, ctx })`, which has the functions of `useUtils()` on the server.
const HELPERS = `
import type { Tl_Record } from "@trpc/server";
import type { Tl_Utils } from "@trpc/react-query";
type Tl_More = { queryClient: any; dehydrate(options?: any): any };
export declare function createServerSideHelpers<R = any>(options: { router?: R; [option: string]: any }): Tl_Utils<Tl_Record<R>, Tl_Record<R>, ""> & Tl_More;
export declare const createProxySSGHelpers: typeof createServerSideHelpers;
export declare const createSSGHelpers: any;
`;

// `createHydrationHelpers(caller, getQueryClient)`: on the server, `api.post.all()` asks and `api.post.all.prefetch()`
// asks early for the screen.
const RSC = `
import type { Tl_Procedure, Tl_Record, Tl_Step } from "@trpc/server";
export interface Tl_AskHere<In, Out, At> { (input?: In): Promise<Out>; prefetch: Tl_AskEarlyHere<In, Out, At>; prefetchInfinite: Tl_AskEarlyHere<any, Out, At> }
export interface Tl_AskEarlyHere<In, Out, At> { (input?: In, options?: any): Promise<void> }
export type Tl_Here<Record, Root, Path extends string> = {
  [Name in keyof Record]: Record[Name] extends Tl_Procedure<any, infer In, infer Out>
    ? Tl_AskHere<In, Out, { path: Tl_Step<Path, Name>; root: Root }>
    : Tl_Here<Tl_Record<Record[Name]>, Root, Tl_Step<Path, Name>>;
};
export declare function createHydrationHelpers<R>(caller: any, getQueryClient: any): { trpc: Tl_Here<Tl_Record<R>, Tl_Record<R>, "">; HydrateClient: (props: any) => any };
`;

// `trpc.post.all.queryOptions(input)`, which is given to the hooks of React Query itself.
const OPTIONS = `
import type { Tl_Procedure, Tl_Record, Tl_Step } from "@trpc/server";
import type { TRPCClient } from "@trpc/client";
import type { InfiniteData, Tl_Key, UseInfiniteQueryOptions, UseMutationOptions, UseQueryOptions } from "@tanstack/react-query";
export interface Tl_MakeQuery<In, Out, At> { <Data = Out>(input?: In | symbol, options?: UseQueryOptions<Out, any, Data>): UseQueryOptions<Out, any, Data> & { queryKey: Tl_Key<Out> } }
export interface Tl_MakeInfinite<In, Out, At> { <Data = InfiniteData<Out>>(input?: any, options?: UseInfiniteQueryOptions<Out, any, Data>): UseInfiniteQueryOptions<Out, any, Data> & { queryKey: Tl_Key<InfiniteData<Out>> } }
export interface Tl_MakeMutation<In, Out, At> { <Context = any>(options?: UseMutationOptions<Out, any, In, Context>): UseMutationOptions<Out, any, In, Context> }
export interface Tl_MakeKey<In, Out, At> { (input?: any): Tl_Key<Out> }
export interface Tl_MakeInfiniteKey<In, Out, At> { (input?: any): Tl_Key<InfiniteData<Out>> }
export interface Tl_MakePathKey<At> { (): readonly unknown[] }
export interface Tl_MakeFilter<In, Out, At> { (input?: any, filters?: any): { queryKey: Tl_Key<Out>; [option: string]: any } }
export interface Tl_MakeInfiniteFilter<In, Out, At> { (input?: any, filters?: any): { queryKey: Tl_Key<InfiniteData<Out>>; [option: string]: any } }
export interface Tl_MakePathFilter<At> { (filters?: any): { queryKey: readonly unknown[]; [option: string]: any } }
export interface Tl_Path<At> { pathKey: Tl_MakePathKey<At>; pathFilter: Tl_MakePathFilter<At> }
export interface Tl_QueryMakers<In, Out, At> extends Tl_Path<At> {
  queryOptions: Tl_MakeQuery<In, Out, At>;
  infiniteQueryOptions: Tl_MakeInfinite<In, Out, At>;
  queryKey: Tl_MakeKey<In, Out, At>;
  infiniteQueryKey: Tl_MakeInfiniteKey<In, Out, At>;
  queryFilter: Tl_MakeFilter<In, Out, At>;
  infiniteQueryFilter: Tl_MakeInfiniteFilter<In, Out, At>;
}
export interface Tl_MutationMakers<In, Out, At> extends Tl_Path<At> { mutationOptions: Tl_MakeMutation<In, Out, At>; mutationKey(): readonly unknown[] }
export type Tl_Makers<Record, Root, Path extends string> = Tl_Path<{ path: Path; root: Root }> & {
  [Name in keyof Record]: Record[Name] extends Tl_Procedure<infer Kind, infer In, infer Out>
    ? Kind extends "query"
      ? Tl_QueryMakers<In, Out, { path: Tl_Step<Path, Name>; root: Root }>
      : Kind extends "mutation"
        ? Tl_MutationMakers<In, Out, { path: Tl_Step<Path, Name>; root: Root }>
        : { subscriptionOptions: any }
    : Tl_Makers<Tl_Record<Record[Name]>, Root, Tl_Step<Path, Name>>;
};
export type TRPCOptionsProxy<R> = Tl_Makers<Tl_Record<R>, Tl_Record<R>, "">;
export declare function createTRPCContext<R>(options?: any): { TRPCProvider: (props: any) => any; useTRPC: () => TRPCOptionsProxy<R>; useTRPCClient: () => TRPCClient<R> };
export declare function createTRPCOptionsProxy<R = any>(options: { router?: R; [option: string]: any }): TRPCOptionsProxy<R>;
export declare const useSubscription: any;
export type inferInput<P> = P extends Tl_QueryMakers<infer In, any, any> ? In : P extends Tl_MutationMakers<infer In, any, any> ? In : any;
export type inferOutput<P> = P extends Tl_QueryMakers<any, infer Out, any> ? Out : P extends Tl_MutationMakers<any, infer Out, any> ? Out : any;
`;

const FILES = {
  server: SERVER,
  client: CLIENT,
  "react-query": HOOKS,
  "react-query/server": HELPERS,
  "react-query/rsc": RSC,
  "react-query/shared": 'export * from "@trpc/react-query";\n',
  next: NEXT,
  "tanstack-react-query": OPTIONS,
};
const USES = /["']@trpc\/([\w-]+(?:\/[\w./-]+)?)["']/g;
const ANYTHING = "declare const anything: any;\nexport = anything;\n";

// path -> text of each file to add, or nothing when the repo does not use tRPC.
export function trpcTypes(files) {
  const parts = new Set();
  for (const [file, text] of Object.entries(files)) {
    if (!/\.[cm]?[jt]sx?$/.test(file) || !text.includes("@trpc/")) continue;
    for (const [, part] of text.matchAll(USES)) parts.add(part.replace(/\.js$/, ""));
  }
  if (!parts.size) return {};
  const types = {};
  for (const part of new Set([...Object.keys(FILES), ...parts])) {
    if (!part.includes("/")) {
      const exports = { ".": "./index.d.ts", "./*": "./*/index.d.ts" };
      types[`node_modules/@trpc/${part}/package.json`] = JSON.stringify({
        name: `@trpc/${part}`,
        types: "index.d.ts",
        exports,
      });
    }
    types[`node_modules/@trpc/${part}/index.d.ts`] = FILES[part] || ANYTHING;
  }
  return types;
}
