/** The first page: where each kind of work is done. */

import { Link } from "react-router-dom";
import { Shell } from "../components/Shell";
import { START_PAGES } from "../components/nav";

export function Home() {
  return (
    <Shell title="Home">
      <h2 id="home-start">Start here</h2>
      <ul className="r4-start" aria-labelledby="home-start">
        {START_PAGES.map((page) => (
          <li key={page.path}>
            <Link to={page.path} className="r4-start-link">
              {page.label}
            </Link>
            <span className="r4-muted">{page.about}</span>
          </li>
        ))}
      </ul>
    </Shell>
  );
}
