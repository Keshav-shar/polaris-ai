// A stand-in for an AWS SDK v3 client: records every command (by class name + input) and answers through `respond`,
// which may throw to simulate a service error. No network, no SDK middleware.
export type SentCommand = { name: string; input: Record<string, unknown> };

export function fakeAwsClient(respond: (command: SentCommand, index: number) => unknown = () => ({})) {
  const sent: SentCommand[] = [];
  const client = {
    send: async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
      const entry = { name: command.constructor.name, input: command.input };
      sent.push(entry);
      return respond(entry, sent.length - 1);
    },
  };
  return { client, sent };
}

// What DynamoDB throws when a ConditionExpression is false.
export function conditionalFailure(): Error {
  const error = new Error("The conditional request failed");
  error.name = "ConditionalCheckFailedException";
  return error;
}
