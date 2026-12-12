
import React, {
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

import { MonacoBinding } from "y-monaco";
import { loadWithLf } from "../lib/lineEndings";
import PageLoader from "./PageLoader";

const MonacoEditor = React.lazy(() =>
  import("@monaco-editor/react")
);

const CodeEditor = ({
  language = "javascript",
  ydoc,
  isYjsReady = false,
}) => {
  const editorRef = useRef(null);
  const monacoRef = useRef(null);
  const bindingRef = useRef(null);

  const [isEditorMounted, setIsEditorMounted] = useState(false);
  const [bindingError, setBindingError] = useState(null);

  // --------------------------------------------------
  // MONACO MOUNT
  // --------------------------------------------------

  const handleEditorMount = useCallback((editor, monaco) => {
    editorRef.current = editor;
    monacoRef.current = monaco;

    setIsEditorMounted(true);
    setBindingError(null);

    console.log("Monaco editor mounted");
  }, []);

  // --------------------------------------------------
  // MONACO UNMOUNT
  // --------------------------------------------------

  const handleEditorUnmount = useCallback((editor) => {
    if (bindingRef.current) {
      bindingRef.current.destroy();
      bindingRef.current = null;
    }

    if (editorRef.current === editor) {
      editorRef.current = null;
      monacoRef.current = null;
      setIsEditorMounted(false);
    }

    console.log("Monaco editor unmounted");
  }, []);

  // --------------------------------------------------
  // MONACO + YJS BINDING
  // --------------------------------------------------

  useEffect(() => {
    if (
      !isEditorMounted ||
      !isYjsReady ||
      !ydoc ||
      !editorRef.current
    ) {
      return;
    }

    if (bindingRef.current) {
      return;
    }

    const editor = editorRef.current;
    const model = editor.getModel();

    if (!model) {
      const message = "Monaco editor model is unavailable";

      console.error(message);
      setBindingError(message);

      return;
    }

    let binding;

    try {
      const ytext = ydoc.getText("code");

      loadWithLf(ytext, model);

      binding = new MonacoBinding(
        ytext,
        model,
        new Set([editor]),
        null
      );

      bindingRef.current = binding;
      setBindingError(null);

      console.log("Yjs successfully bound to Monaco");
    } catch (error) {
      console.error("Failed to initialize Yjs Monaco binding:", error);

      setBindingError(
        "Could not initialize collaborative editing."
      );

      return;
    }

    return () => {
      if (bindingRef.current === binding) {
        binding.destroy();
        bindingRef.current = null;

        console.log("Yjs Monaco binding destroyed");
      }
    };
  }, [isEditorMounted, isYjsReady, ydoc]);

  // --------------------------------------------------
  // UPDATE EDITOR LANGUAGE
  // --------------------------------------------------

  useEffect(() => {
    if (!isEditorMounted || !editorRef.current || !monacoRef.current) {
      return;
    }

    const model = editorRef.current.getModel();

    if (model) {
      monacoRef.current.editor.setModelLanguage(
        model,
        language
      );
    }
  }, [language, isEditorMounted]);

  // --------------------------------------------------
  // RENDER
  // --------------------------------------------------

  return (
    <Suspense fallback={<PageLoader />}>
      <div className="border rounded-lg overflow-hidden shadow">
        <MonacoEditor
          height="500px"
          defaultLanguage={language}
          theme="vs-dark"
          onMount={handleEditorMount}
          onUnmount={handleEditorUnmount}
          options={{
            fontSize: 14,
            minimap: {
              enabled: false,
            },
            scrollBeyondLastLine: false,
            automaticLayout: true,
            readOnly: !isYjsReady || Boolean(bindingError),
          }}
        />

        {!isYjsReady && (
          <div className="px-3 py-2 text-xs bg-gray-800 text-gray-300">
            Connecting collaborative editor...
          </div>
        )}

        {isYjsReady && bindingError && (
          <div className="px-3 py-2 text-xs bg-red-900 text-red-200">
            {bindingError}
          </div>
        )}
      </div>
    </Suspense>
  );
};

export default CodeEditor;
