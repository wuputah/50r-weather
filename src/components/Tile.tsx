interface TileProps {
  title: string;
  value: string;
  sublines?: string | string[];
}

export function Tile({ title, value, sublines }: TileProps) {
  const lines = (Array.isArray(sublines) ? sublines : [sublines]).filter((line): line is string => Boolean(line));

  return (
    <div className="tile">
      <h2>{title}</h2>
      <div className="value">{value}</div>
      {lines.map((line, i) => (
        <small key={i}>{line}</small>
      ))}
    </div>
  );
}
