export interface ListingPresentationOptions {readonly directory?: string; readonly json?: boolean}
export const listingOptions = [
    {flags: '--directory <directory>', description: 'Start discovery in this directory (default: current directory)'},
    {flags: '-m, --module <pattern>', description: 'Select by logical module name (case-sensitive regex)'},
    {flags: '-c, --component <pattern>', description: 'Select by component name (case-sensitive regex)'},
    {flags: '--project <pattern>', description: 'Select by logical project name (case-sensitive regex)'},
    {flags: '--folder <pattern>', description: 'Select by workspace-relative module directory (case-sensitive regex, forward slashes)'},
    {flags: '--json', description: 'Emit JSON instead of a table'}
];
