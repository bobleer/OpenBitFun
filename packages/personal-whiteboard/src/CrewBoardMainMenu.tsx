import { MainMenu } from '@excalidraw/excalidraw';

export function CrewBoardMainMenu() {
  const Items = MainMenu.DefaultItems;
  return (
    <MainMenu>
      <Items.LoadScene />
      <Items.SaveToActiveFile />
      <Items.Export />
      <Items.SaveAsImage />
      <Items.SearchMenu />
      <Items.CommandPalette />
      <Items.Help />
      <Items.ClearCanvas />
      <Items.ToggleTheme />
      <Items.ChangeCanvasBackground />
    </MainMenu>
  );
}
