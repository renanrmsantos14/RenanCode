export const CLIENT_NAME_ARGUMENT_PREFIX = "--t3-client-name=";

/** The computer's name without the `.local` macOS appends, or undefined when it has none. */
export function readClientNameArgument(
  argv: ReadonlyArray<string> | undefined,
): string | undefined {
  const name = argv
    ?.find((argument) => argument.startsWith(CLIENT_NAME_ARGUMENT_PREFIX))
    ?.slice(CLIENT_NAME_ARGUMENT_PREFIX.length)
    .replace(/\.local$/i, "")
    .trim();
  return name === undefined || name === "" ? undefined : name;
}
