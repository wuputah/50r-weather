interface TileProps {
  title: string;
  value: string;
  secondaryValue?: string;
  sublines?: string | string[];
}

export function Tile({ title, value, secondaryValue, sublines }: TileProps) {
  const lines = (Array.isArray(sublines) ? sublines : [sublines]).filter((line): line is string => Boolean(line));

  return (
    <div className="tile">
      <h2>{title}</h2>
      <div className="value">
        {value}
        {secondaryValue && <span className="value-secondary">{secondaryValue}</span>}
      </div>
      {lines.map((line, i) => (
        <small key={i}>{line}</small>
      ))}
    </div>
  );
}
