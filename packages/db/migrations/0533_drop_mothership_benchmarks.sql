-- migration-safe: contract of #11566 (shipped in v0.9.86): the benchmark console and every reader and writer of mothership_benchmark_runs were removed; its only reference is the cascade FK to mothership_benchmarks, dropped with it.
DROP TABLE IF EXISTS "mothership_benchmark_runs";--> statement-breakpoint
-- migration-safe: contract of #11566 (shipped in v0.9.86): the benchmark console and every reader and writer of mothership_benchmarks were removed; mothership_benchmark_runs, its only dependent, is dropped above.
DROP TABLE IF EXISTS "mothership_benchmarks";
