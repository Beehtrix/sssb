import type { ESLint, Linter, Rule } from 'eslint'

export interface AppConfigOptions {
    /**
     * The app's directory, as an absolute path: `import.meta.dirname` from the app's own `eslint.config.mjs`, or
     * `join(import.meta.dirname, 'apps/<app>')` from a workspace root. A last segment of `*` means every app in
     * that directory.
     */
    root: string
}

export interface PackageConfigOptions {
    /**
     * The package's directory, as an absolute path, or a directory of packages with a last segment of `*`:
     * `join(import.meta.dirname, 'packages/*')` from the workspace root's `eslint.config.mjs`.
     */
    root: string
}

export interface SssbPlugin extends ESLint.Plugin {
    meta: { name: string; version: string; namespace: 'sssb' }
    rules: Record<string, Rule.RuleModule>
    configs: {
        /** The base config and every app-side fence, each block anchored (`basePath`) at `root`, or at its parent directory when `root`'s last segment is `*`. */
        app(options: AppConfigOptions): Promise<Linter.Config[]>
        /** The base config and the fences for a workspace's own packages, over every file of each package (its tests spared as an app's are), each block anchored (`basePath`) at `root`, or at its parent directory when `root`'s last segment is `*`. */
        package(options: PackageConfigOptions): Promise<Linter.Config[]>
    }
}

declare const plugin: SssbPlugin
export default plugin
