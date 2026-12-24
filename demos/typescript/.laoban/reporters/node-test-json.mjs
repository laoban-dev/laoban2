// Node's structured aggregate summary, not its per-file summaries or console text.
export default async function* report(events) {
    for await (const event of events) {
        if (event.type === 'test:summary' && event.data.file === undefined)
            yield JSON.stringify(event.data) + '\n';
    }
}
