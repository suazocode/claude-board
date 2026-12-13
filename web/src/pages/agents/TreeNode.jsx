import AgentCard from './AgentCard.jsx';

// A node and, below it, its reports joined by thin connector lines (pure CSS, no library).
export default function TreeNode({ node, onOpen, onDrop }) {
  return (
    <div className="flex flex-col items-center">
      <AgentCard agent={node} onOpen={onOpen} onDrop={onDrop} />
      {node.children.length > 0 && (
        <>
          <div className="h-6 w-px bg-line" />
          <div className="flex items-start pt-6">
            {node.children.map((c) => (
              <div key={c.id} className="relative px-2 before:absolute before:-top-6 before:left-1/2 before:h-6 before:w-px before:bg-line after:absolute after:-top-6 after:h-px after:bg-line after:left-0 after:right-0 first:after:left-1/2 last:after:right-1/2 only:after:hidden">
                <TreeNode node={c} onOpen={onOpen} onDrop={onDrop} />
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
