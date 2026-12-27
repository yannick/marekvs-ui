import "@fontsource-variable/jetbrains-mono/wght.css";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/components.css";
import { render } from "solid-js/web";
import { App } from "./App";

render(() => <App />, document.getElementById("app")!);
