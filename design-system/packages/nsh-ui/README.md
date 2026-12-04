# OpenBitFun NSH component library

The package provides OpenBitFun components for the shared NSH interface. Use `UiTheme` with resolved `@openbitfun/design-tokens` and `@openbitfun/theme-openbitfun` values, or use an existing host’s appearance provider. Components consume the same tokens, brand artwork, and catalog names as the design system on `main`.

```tsx
import { Button, UiTheme } from "@openbitfun/nsh-ui";

<UiTheme.Provider value={appearance}>
  <Button label="Open workspace" onPress={openWorkspace} />
</UiTheme.Provider>
```

The `mobile`, `flow-chat`, `brand`, and `registry` subpaths expose the corresponding shared components and catalog. The `conversation` and `color-picker` subpaths remain available to existing consumers. Tool cards render view models and accept callbacks. The host owns backend calls and persistent state.

NSH bundles images imported inside the app directory. For the two raster brand components, import the canonical images in the app and pass them with `source` or through `UiTheme.artwork`. Both images are included in the distribution’s `artwork` directory. The package renders the outline mark using the shared vector geometry when the raster artwork is unavailable.

Run the design-system check from the repository root.

```sh
pnpm run design-system:check
```

The build checks the catalog against `@openbitfun/ui/registry`, verifies the generated vector artwork, and compiles the NSH component preview. The portable TSX package and the catalog manifest are in `dist/package`. The compiled native preview is in `dist/preview`. Design Lab provides localized, interactive specimens for visual inspection.
