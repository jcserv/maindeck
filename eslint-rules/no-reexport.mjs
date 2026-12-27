const message =
  "Do not re-export '{{name}}' from another module. Import it from the module that defines it. See AGENTS.md.";

const noReexport = {
  meta: {
    type: "problem",
    docs: { description: "Disallow re-exports, including barrel files" },
    schema: [],
    messages: { reexport: message },
  },
  create(context) {
    const { sourceCode } = context;
    return {
      ExportAllDeclaration(node) {
        context.report({ node, messageId: "reexport", data: { name: "*" } });
      },
      ExportNamedDeclaration(node) {
        if (node.declaration) return;
        const moduleScope = sourceCode.getScope(node);
        for (const specifier of node.specifiers) {
          const name = specifier.local.name ?? specifier.local.value;
          const imported =
            node.source !== null ||
            moduleScope.set
              .get(name)
              ?.defs.some((definition) => definition.type === "ImportBinding");
          if (imported) {
            context.report({ node: specifier, messageId: "reexport", data: { name } });
          }
        }
      },
    };
  },
};

export default noReexport;
