export const defaultPort = 4318;

export function localAddress() {
	const input = process.env.WB_PORT ?? String(defaultPort);
	const port = Number(input);
	if (
		!/^\d+$/.test(input) ||
		!Number.isInteger(port) ||
		port < 1 ||
		port > 65535
	)
		throw new Error("Invalid WB_PORT");
	return { port, origin: new URL(`http://127.0.0.1:${port}`).origin };
}
