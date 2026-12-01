import { Link } from "react-router-dom";
import { useDocumentTitle } from "../lib/hooks";
import { Empty } from "../components/ui";

export function NotFound() {
  useDocumentTitle("Not found");
  return (
    <div className="card">
      <Empty
        title="This page does not exist"
        action={
          <Link className="btn sm primary" to="/">
            Back to the arena
          </Link>
        }
      >
        Check the link, or browse open matches and the leaderboard from the arena.
      </Empty>
    </div>
  );
}
